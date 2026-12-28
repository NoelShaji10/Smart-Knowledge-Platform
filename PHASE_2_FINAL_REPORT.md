# Phase 2 verification and release review

14 December 2026 · Smart Knowledge Platform · working tree over `c6cbf301`

**All nine workstreams passed their local acceptance gates.** Phase 1 recorded 887 tests, 27 strict security tests and 15 migrations. The current suite has 108 additional tests and five additive migrations. The security and focused suites overlap the regression total. The browser check runs separately. No production rollout, commit, push, dependency addition, database reset or Docker resource removal.

## What changed

| Workstream | Verified behavior | Implementation and regression evidence |
|---|---|---|
| W1 | A database pointer identifies a committed immutable recovery object. A failed upload or rolled-back publication cannot replace it. Recovery generation is independent of numbered history. | [publishSnapshot and loadRoomSnapshot](apps/collab-server/src/snapshot-service.ts), [storage keys](packages/storage/src/snapshots.ts), [real fencing and recovery](tests/integration/cross-instance-fencing.test.ts) |
| W2 | Only revisions captured for a committed save receive confirmation. Final disconnect retains dirty state, retries the session-end operation and blocks graceful exit on failure. | [queueRoomPersistence, finalizeRoom and drainRooms](apps/collab-server/src/room-manager.ts), [shutdown fixture](tests/integration/fixtures/blocked-drain.ts), [restart fixture](tests/integration/fixtures/recovery-writer.ts) |
| W4a | Invalid production secrets fail startup. Private commands use a separate authenticated listener with explicit private addressing. | [parseEnv and privateOrigin](packages/config/src/env.ts), [createCollabServer](apps/collab-server/src/server.ts), [configuration tests](packages/config/src/env.test.ts) |
| W6a | PostgreSQL enforces owner precedence and document restrictions on admins. REST edits require proof from a synchronized, authorized live session. | [documentAccess](packages/database/src/document-access.ts), [applyLiveEdit](apps/collab-server/src/live-edit.ts), [authority integration tests](tests/integration/document-authority.test.ts) |
| W4b | Internal version operations bind actor, workspace and document and recheck authority through publication. | [assertVersionActor](apps/collab-server/src/version-authority.ts), [version integration tests](tests/integration/version-checkpoint-permissions-bugfix.test.ts) |
| W6b | Mutation and success event share a transaction. Runtime audit privileges restrict mutation and direct partition access. | [emitAuditEvent](packages/database/src/audit.ts), [audit coverage](tests/integration/audit-coverage.test.ts), [audit security](tests/security/invariant-5-audit-completeness.test.ts) |
| W3a | Each live batch verifies a locked workspace revision. Stale sockets lose access even when Redis notifications are missed. | [AccessDispatch](apps/collab-server/src/access-dispatch.ts), [ticket route](apps/api-server/src/routes/ws-ticket.ts), [live tests](tests/integration/live-revocation.test.ts) |
| W3b | Confirmed cache is account-scoped and read-only for the authenticated session, at most 15 minutes and bounded by token expiry. Cold launch stays locked. Disconnected edits never merge. | [read cache](apps/web/src/lib/read-cache.ts), [collaboration provider](apps/web/src/lib/collab-provider.ts), [browser fixture](tests/integration/fixtures/offline-browser.ts) |
| W5 | Opt-in replicas share updates and awareness. One owner publishes state. Restore requires ordered prior work and retires old sessions. | [Cluster](apps/collab-server/src/cluster.ts), [Presence](apps/collab-server/src/presence.ts), [two-process tests](tests/integration/distributed-room.test.ts) |

See the [architecture and sequence diagram](docs/ARCHITECTURE.md), [approved decisions](PHASE_2_DECISIONS.md) and [workstream log](PHASE_2_PROGRESS.md) for the authorization matrix, rollout details, earlier failures, exact file inventories and verification history. The five pg-boss identities are unchanged. No AI or RAG feature work was included.

## Final verification

Used the PowerShell setup in [the handoff](PHASE_2_HANDOFF.md), with `NODE_ENV=test`, mock email, mandatory database setup, local PostgreSQL on 5433, Redis DB 1 on 6379 and MinIO on 9000. Verified `knowledge_test` as both `knowledge_app` (runtime) and `app` (migration). All three local containers reported healthy. This verification makes no claim about live AI or vector infrastructure.

| Gate | Result | Duration |
|---|---|---|
| `pnpm typecheck --force` | 24/24 tasks, zero cached | 15.634 s |
| `pnpm test` | 995/995 in 99 files | 235.91 s |
| `$env:REQUIRE_DB = '1'; pnpm test:security` | 29/29 in 12 files | 14.82 s |
| `pnpm test tests/integration/distributed-room.test.ts` | 7/7 | 57.57 s |
| Chrome, two tabs and real editor | Passed | Separate smoke run |
| SQL ledger | 20/20 filenames matched | 0020 rehearsed with rollback on 2,174 rows |
| `git diff --check` | Passed | Tracked changes |

No failures, skips, setup errors or timeouts in the final suites. The local 101-editor probe recorded 5.79 ms at p95 (peak event-loop delay 18.55 ms) against the 150 ms threshold. This measures loopback delivery to an observer. A previous W3a run recorded 528.07 ms during competing work. Repeat under representative load before capacity planning.

### Distributed acceptance

[Two independent Node processes](tests/integration/fixtures/cluster-node.ts) used different ports and IDs, real WebSocket tickets and shared test services. Faults were isolated to the fixtures.

1. A late joiner saw the first write. Concurrent inserts and a delete converged without echoed updates. Room counts and Redis subscriptions returned to zero.
2. A routed checkpoint retry produced one numbered operation. With a message delayed, a replica supplied the prior edit during prepare. An additional write during the pause closed its socket. Restore advanced the epoch once, retired the old sockets and produced one restore audit event. The fresh client's bytes matched the committed snapshot. Releasing the delayed frame and retrying restore preserved the new content.
3. Presence propagated and cleared on ordinary disconnect. Revocation invalidated both processes' sessions.
4. A dropped deletion was recovered. A short interruption deferred restore with HTTP 503 and editing resumed after recovery.
5. A replica handle authorized a routed edit. Both clients and the stored head agreed. The closed handle was denied.
6. The owner exited after commit before its checkpoint response. A replacement process joined at the configured address. Retrying the same ID returned one version with surviving edits preserved in the head.
7. A Redis interruption over 30 seconds produced two immutable candidates. Presence expired and the canonical pointer stayed fixed. Recovery merged eligible state and committed the surviving change.

The initial W5 baseline failed on a late join and isolated dirty room. The first full implementation run passed 994/995. The blocked shutdown fixture caught a 401 response where the drain contract required 503. The corrected private handler checks drain before authentication for ordinary commands. The targeted shutdown test passed and the complete rerun verified the correction. [Progress](PHASE_2_PROGRESS.md) includes the constructor, barrier cleanup and presence assertion corrections.

### Browser reproduction

After applying the handoff environment, use the existing local runner.

```powershell
$cli = node -e "const p=require('path'); console.log(p.join(p.dirname(require.resolve('vite-node/package.json',{paths:[p.dirname(require.resolve('vitest'))]})),'vite-node.mjs'))"
node $cli --config vitest.config.ts tests/integration/fixtures/offline-browser.ts
```

Headless Chrome exercised the actual editor, API, WebSocket connection, IndexedDB and two tabs. The fixture simulated connectivity transitions and checked denied PATCH requests, refreshed content, downgrade, persistence, cold launch, legacy retirement, blocked deletion, expiry, account switching, inactive purge and cross-tab logout. The browser and multi-process checks are separate. No multi-host browser or physical network partition was tested.

## Migration inventory

The first 15 files predate Phase 2. Apply the five new files in order with `pnpm db:migrate` using the designated migration connection. No applied SQL was rewritten.

| Migration | Responsibility |
|---|---|
| [0001_initial_schema.sql](packages/database/migrations/0001_initial_schema.sql) | Base workspace and document schema |
| [0002_auth_tables.sql](packages/database/migrations/0002_auth_tables.sql) | Authentication tables |
| [0003_rls_security_hardening.sql](packages/database/migrations/0003_rls_security_hardening.sql) | Row-level isolation |
| [0004_role_privilege_separation.sql](packages/database/migrations/0004_role_privilege_separation.sql) | Runtime and migration privileges |
| [0005_document_hierarchy.sql](packages/database/migrations/0005_document_hierarchy.sql) | Document hierarchy |
| [0006_version_trigger_restore.sql](packages/database/migrations/0006_version_trigger_restore.sql) | Restore trigger value |
| [0007_fix_document_permissions_rls_recursion.sql](packages/database/migrations/0007_fix_document_permissions_rls_recursion.sql) | Permission policy recursion correction |
| [0008_document_fencing_token.sql](packages/database/migrations/0008_document_fencing_token.sql) | Document fencing counter |
| [0009_audit_events_default_partition.sql](packages/database/migrations/0009_audit_events_default_partition.sql) | Default audit partition |
| [0010_workspace_invitations.sql](packages/database/migrations/0010_workspace_invitations.sql) | Workspace invitations |
| [0011_invitation_email_delivery.sql](packages/database/migrations/0011_invitation_email_delivery.sql) | Invitation mail delivery |
| [0012_invitation_delivery_claims_and_recovery.sql](packages/database/migrations/0012_invitation_delivery_claims_and_recovery.sql) | Delivery claims and recovery |
| [0013_authoritative_email_verification.sql](packages/database/migrations/0013_authoritative_email_verification.sql) | Authoritative email verification |
| [0014_pgboss_schema_privileges.sql](packages/database/migrations/0014_pgboss_schema_privileges.sql) | pg-boss schema privileges |
| [0015_workspace_member_user_visibility.sql](packages/database/migrations/0015_workspace_member_user_visibility.sql) | Workspace member visibility |
| [0016_committed_recovery.sql](packages/database/migrations/0016_committed_recovery.sql) | Nullable recovery generation and unique per-document operation ID |
| [0017_effective_document_permissions.sql](packages/database/migrations/0017_effective_document_permissions.sql) | Effective document authority and RLS |
| [0018_audit_privileges.sql](packages/database/migrations/0018_audit_privileges.sql) | Append-only audit privileges and default grants |
| [0019_workspace_access_revision.sql](packages/database/migrations/0019_workspace_access_revision.sql) | Workspace access revisions and invalidation triggers |
| [0020_restore_epoch.sql](packages/database/migrations/0020_restore_epoch.sql) | Independent document restore epoch, existing rows start at zero |

## Deployment dependencies and residual risks

1. **Before rollout**, review all uncommitted files including new fixtures and SQL. Rehearse migrations on a representative copy and check legacy object lineage. Stop old writers and drain active rooms before switching. Deploy compatible collaboration, API and browser builds together. Older clients lack current revision and editing proofs.
2. **Keep distributed mode off until staging validation.** Provision independent secrets, TLS, internal network restrictions, matching static membership and unique node IDs. Check origin reachability in both directions. One unavailable configured member can stall saves, restore or drain. Measure private state transfers, PostgreSQL revision checks, Redis traffic and large-room memory under realistic load. No production topology was configured.
3. **Operate for recovery.** Alert on blocked or isolated rooms and failed candidate writes. Unacknowledged memory-only changes can be lost on forced termination. Establish retention and cleanup for staged objects and old-epoch candidates while preserving all referenced objects. Retry numbered commands with their original idempotency key. Review explicit grants for future tables and partitions.
4. **Respect offline limits.** Revocation cannot erase an offline device. The bounded read grant and local cleanup constrain exposure. Validate browser storage behavior and managed-device policy before wider release.
5. **Rollback** by quiescing writes, draining nodes and retaining the ledger, pointers, epochs, versions and objects. Switch only to a compatible build. To leave distributed mode, drain the entire group before starting one compatible server with both cluster settings omitted. Never run a legacy mutable writer against the new heads.

The next action is review and staging preparation. No deployment authorization is implied.
