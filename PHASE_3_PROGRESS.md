# Phase 3 · Progress and verification record

28 December 2026 · Phase 3A authorized. Review started on clean a3a7a0734a5756a4c5897b612fbf45da12b9da7a. The earlier Phase 2 inventory is now tracked. R1–R3 approved as recommended.

[Execution criteria](PHASE_3A_EXECUTION_PLAN.md) · [Decisions](PHASE_3_DECISIONS_REQUIRED.md) · [Handoff](PHASE_3_HANDOFF.md) · [3B gates](PHASE_3B_RELEASE_CHECKLIST.md)

| ID | Scope | Status | Evidence |
|---|---|---|---|
| A01 | Establish the actual candidate | Verified | 384 paths, 27 focused, G S F passed |
| A02 | Restrict the migration ledger | Verified | 0021, G M S F passed |
| A03 | Protect restore epochs | Verified | 0022, G M S F W passed |
| A04 | Serialize version authorization and publication | Verified | G S F W passed |
| A05 | Terminate active sessions server-side | Verified | 0023, G M S F W passed |
| A06 | Bind offline reads to committed bytes | Verified | G S F W passed |
| A07 | Bound continuous-edit recovery | Verified | G F W passed |
| A08 | Order single-process restore and retries | Verified | G S F W passed |
| A09 | Establish producer and delivery lifecycle | Verified | G S F passed |
| A10 | Separate core and optional health | Verified | G F passed |
| A11 | Reproduce CI, production build and application images | Verified locally | G S F W P passed, offline scan pending |
| A12 | Correct user workflows | Verified locally | G S F W P passed |
| A13 | Local backup and restore rehearsal | Verified locally | G S F and local rehearsal passed |
| A14 | Minimal instrumentation | Verified locally | G S F and image log checks passed |
| A15 | Local performance, security and exit review | Verified locally | G S F W P and final recovery passed |

3B is deferred in full. Distributed activation remains separately gated. Historical results are reference data only.

## Append-only checkpoint format

For each attempt append date, revision and diff scope, row, status, reproduced failure and cause, changed/partial files and functions, migration IDs and targets, commands, result counts and durations, failures/skips/timeouts, acceptance evidence, decisions, rollback and exact next operation. Mark verified only after all applicable checks pass. Preserve previous failures and link corrections.

### A01 · 28 December

Budget service exposes no numerical limit. Verified Git HEAD a3a7a07, 384 tracked paths, 101 changes since c6cbf301 and six pending planning files. Test DB initially refused connection. Started Docker Desktop and existing core containers only. Verified knowledge_test on localhost:5433 as knowledge_app and app, all 20 ledger IDs match, Redis DB 1 PONG and both bucket HEAD requests 200. Started forced typecheck, strict and full baseline in sequence.

A01 red evidence on a3a7a07. No export manifest command in scripts/ or package.json. New scripts/release-manifest.test.ts via pnpm test scripts/release-manifest.test.ts failed 8/8 with Cannot find module './release-manifest.cjs'. Uncached typecheck 24/24, 16.297 s. Mandatory security 29/29, 24.56 s. Baseline full suite reported an existing invitation reconciliation failure in tests/integration/phase5-e2e.test.ts with a full batch of 50 historical rows including 38 expirations. Investigate separately from manifest checks.

A01 inherited failure on `pnpm test` with REQUIRE_DB=1, 994/995 passed in 278.04 s. Group 5 “reconciles stranded queued invitations committed before API crash without plaintext secrets” expected 0 to be greater than or equal to 1 at tests/integration/phase5-e2e.test.ts:654. Reproduced with `pnpm exec vitest run tests/integration/phase5-e2e.test.ts -t 'reconciles stranded'` in 3.28 s (1 failed, 18 filtered). The old assertion could also credit another fixture. The test now places its own row first, selects one and checks identity, encrypted payload and absence of a token field. No worker changes. A09 must test backlog progress when nonpending rows occupy an entire batch in apps/workers/src/handlers/reconcile-invitations.ts. The isolated test does not certify that behavior.

`pnpm test scripts/release-manifest.test.ts` 8/8 in 0.332 s. `pnpm test tests/integration/phase5-e2e.test.ts scripts/release-manifest.test.ts` 27/27 in 6.96 s. git diff --check passed with line ending warnings. Baseline and reruns use the PHASE_2_HANDOFF.md process environment and mandatory DB. Rollback of A01 affects only added manifest scripts and fixture edits. No DB migration.

#### Committed candidate inventory

Node 22.18.0, pnpm 9.0.0, Git core.autocrlf true. Run `node scripts/release-manifest.cjs` from repository root with Git and tar available. 384 paths in both HEAD and archive, sorted Git tree with blob hashes gives sourceDigest e65716edb4eea87d5f5c18052878b8a1f9caab5d62ec0dc4168a6f74dc5bf493. Lock SHA-256 37a4cdd66b49d427a3295ca8a0f8d7d2c88df45ada7fd4c43be166a71eb08ad5. Includes pre-existing root file `stop`. Excludes pending edits, including this tooling. Path checks do not scan content for secrets. A11 still needs a clean build with the final candidate. Database ledger contains names and times only, so these Git SHA-256 values identify source bytes without attesting historical applied bytes.

| Local image | SHA-256 |
|---|---|
| PostgreSQL | e17e86066e5ef83e0952a9347f5c792b7ece00972e2aa787a6986f471b3dd3d5 |
| Redis | ff02b58f971e7d7d156a1267e283fcbbeee91773b6aa36c49dac28ecfe28eadf |
| MinIO | 14cea493d9a34af32f524e538b8346cf79f3321eff8e708c1e2960462bd8936e |

```
packages/database/migrations/0001_initial_schema.sql 8e2a7e3d877c8e20e5cb818126f05bc6cacf742b9e9c7d81798c76ca910d8b36
packages/database/migrations/0002_auth_tables.sql bbbdecbe37bd7161f00b1fe6e442c68fd773ce9ae3189f4508bb026807a2c5f2
packages/database/migrations/0003_rls_security_hardening.sql aeb66975a381af727e0fed84e197f5ec835fc22cf437670ed7bc63e43926f503
packages/database/migrations/0004_role_privilege_separation.sql a0098c5fe93ee89ecdfd642ef5bcad3cd317da659d831128452f14e2e8104254
packages/database/migrations/0005_document_hierarchy.sql 5e4f36bfa3dd4c60e7fd75e375d0c8589f10f3b466094c1ca8e53fc072990c60
packages/database/migrations/0006_version_trigger_restore.sql 0e60174f62b1d43e9871046627e75b06401943978ce024c49a3db6ce6c173e7a
packages/database/migrations/0007_fix_document_permissions_rls_recursion.sql 4060677c940236b55de7fb67fe445721d0491a0867b1e2b88a8e496d8c2e93f2
packages/database/migrations/0008_document_fencing_token.sql 432ff4db2c5cffd3dbb4f28ffdebbdd26223f41fd2bfcc21a6e924c404802f02
packages/database/migrations/0009_audit_events_default_partition.sql ff3e56c6f78dc14a321dafc4daf22014c9ccf867b99f5e8129df811b59cf7786
packages/database/migrations/0010_workspace_invitations.sql 61f3bcec3f842d44a28ac1f836111ae4f986db2d991bca85454a1dcb064b9dae
packages/database/migrations/0011_invitation_email_delivery.sql 5eb9df1b9ce123d101c5a2af7b1fa60ea035ab70926f005f4c4699f8f7be6aab
packages/database/migrations/0012_invitation_delivery_claims_and_recovery.sql a98c64d71c6d631322049f015f0c5ec95aca62d91f26a3f4252b8173ed249885
packages/database/migrations/0013_authoritative_email_verification.sql c095af3867ad2b84c70fa1acde9b3af41b8d7960d4b13a8a1a3ae736257792fe
packages/database/migrations/0014_pgboss_schema_privileges.sql 2bd5275cf2b70bc76dcc77146ad758852b4a89e52f17721cb51540ec26caaf18
packages/database/migrations/0015_workspace_member_user_visibility.sql 873e3e987de82b335b79afb62d1d6adaf3abf976dc6e2d888cde46762695a963
packages/database/migrations/0016_committed_recovery.sql 44b5b0e1636a58aa1b36052b6cc49fde5a50651ad8ee19645715fa8d6208a628
packages/database/migrations/0017_effective_document_permissions.sql 1251333eec5c2e9202c213f55c5430b49284ac0870f7e16872a9f0b8a1886e6f
packages/database/migrations/0018_audit_privileges.sql c47fcef2ed10a14c348ec50f038a1385852a04bb5b6d78230d7d2b0f1dd956fd
packages/database/migrations/0019_workspace_access_revision.sql 605308f03b1ef144241f6fa93ec90d7e904a56dd23b5916fa86fe6686efcf70f
packages/database/migrations/0020_restore_epoch.sql d072ff070e44c84fc8031afbabbcc30b49a881ced0347b3d08278d6920ecd63b
```

A01 verified. Repeated `pnpm typecheck --force` 24/24 uncached in 14.838 s. `pnpm test` 1003/1003 across 100 files in 276.60 s with no skips, setup failures or timeouts. 101-editor local p95 7.84 ms. Mandatory `pnpm test:security` 29/29 above. Reviewed diff and untracked scripts. No build claim.

### A02 · 28 December

Budget API returned null. Baseline app owns public.schema_migrations and is local superuser. Runtime knowledge_app has arwd via 0004. No backup principal assumed. Check real transactions before adding 0021.

Red on a3a7a07 plus A01. `pnpm test tests/security/real-role-rls.test.ts` 4 failed and 7 passed in 1.17 s. SELECT/INSERT/UPDATE/DELETE each returned “promise resolved ... instead of rejecting” in isolated rolled-back transactions. No destructive or ownership privilege detected. Expected SQLSTATE 42501.

0021_migration_ledger_privileges.sql SHA-256 0434B64441D010578DE238354689378969977CF828E5C2A3D90849C965E3DF49. Reviewed new SQL and tests/security/real-role-rls.test.ts. Disposable loopback PostgreSQL 16 with tmpfs, same image as A01. Clean bootstrap via pnpm db:migrate reached 21. Second database populated with 0001–0020, synthetic workspace, ledger transferred to ordinary migrator, explicit ledger_reader SELECT. First harness read after rollback failed “permission denied for table workspaces” as restricted migrator. Repeated from fresh container with RESET ROLE before counting. In transaction runtime UPDATE false, after rollback true. Two parallel runMigrations() calls as migrator reached exactly 21. pnpm db:migrate repeat unchanged. Old ledger checksum 32b93be84b9a0a322111255946c73ae8 and workspace count 1 throughout. Backup SELECT true and UPDATE false throughout. Disposable containers stopped.

Pinned knowledge_test pnpm db:migrate succeeded, 20 → 21 with prior ID/time checksum 74d0d66acc92972b36023c58f2e68c22 unchanged. Preserved 1427 workspaces, 2735 documents and 11869 events. Runtime read denied. pg-boss 9.0.3 start/getQueueSize('ledger-verification')/stop returned 0 queued, no delivery attempted. pnpm test tests/security/real-role-rls.test.ts tests/integration/audit-coverage.test.ts 15/15 in 3.94 s. pnpm typecheck --force 24/24 in 16.127 s. git diff --check clean except LF warnings. Forward-only grant repair if needed. Do not edit 0021.

A02 verified. Mandatory DB pnpm test:security 34/34 across 12 files in 17.94 s. pnpm test 1008/1008 across 100 files in 270.87 s. No skips, timeouts or setup failures. Local 101-editor p95 10.77 ms. Proceed to A03.

### A03 · 28 December

Budget API null. Pinned DB through 0021. `pnpm exec vitest run tests/integration/document-authority.test.ts tests/integration/cross-instance-fencing.test.ts -t 'restore epoch authority|serializes save'` 6 failed, 5 passed, 56 filtered in 5.29 s. Owner, admin and editor each returned InsertResult and UpdateResult (one row) instead of rejecting nonzero inserts and direct epoch transitions. New synthetic rows only. Viewer, outsider and restore replay assertions passed. 0017 predates 0020. Publication uses withSystemContext and increments on restore.

Added 0022_guard_restore_epoch.sql SHA-256 5D66BA385CCC8243E71CF20190FBFF6591ADC29C1DFD9023243902A8FF6D6B11. Before-row trigger applies alongside 0017. Reviewed both integration diffs and SQL. Repeated A02 disposable rehearsal at 21 → 22 with TRIGGER granted to the test migrator. Clean pnpm db:migrate 22. Populated upgrade fixture's trigger present inside transaction, absent after rollback, present after concurrent runMigrations and repeat pnpm db:migrate. One workspace, prior ledger checksum c3a898c4f4dfb44393a87473b08ec6a1, backup read-only retained. Test container stopped.

Applied pnpm db:migrate on knowledge_test. Unchanged 1505 workspaces, 2884 documents, 12731 events. Ordered ID/epoch checksum 0bd984e768b83511633990fa9f8d15ee and earlier ledger checksum 5703c2d6d46e32f1a5a5037dc90792f9 unchanged. Runtime still denied ledger read. Freeze restore on discrepancy and repair forward. git diff --check passed with line-ending warnings.

A03 verified. pnpm test tests/integration/document-authority.test.ts tests/integration/cross-instance-fencing.test.ts tests/integration/distributed-room.test.ts tests/integration/live-revocation.test.ts 93/93 in 102.96 s. pnpm typecheck --force 24/24 in 14.577 s. Mandatory DB pnpm test:security 34/34 in 17.53 s. PHASE_2_FINAL_REPORT.md Chrome command passed two tabs and real DocumentEditor + WS, offline read, refresh, denial, downgrade, persistence and logout. Direct epoch fields have no UI. Full Next.js workflow remains A12. pnpm test 1018/1018 in 264.34 s. No skips, timeouts or setup failures.

### A04 · 28 December

Budget API null. Review version-authority.ts, snapshot-service.ts and lock_access_revision in 0019. Test opposite transaction orderings and R2 attribution.

Red on a3a7a07 plus A01–A03. `pnpm exec vitest run tests/integration/version-checkpoint-permissions-bugfix.test.ts tests/integration/audit-coverage.test.ts -t 'orders publication|invent an actor'` 10 failed, 27 filtered in 7.43 s. Both checkpoint and restore admitted competing removal, downgrade, override at final authorization, and archive at replay (“promise resolved undefined instead of rejecting”). Audit-coverage tests observed non-null actor with and without disconnect hint on system update. Expected lock timeout 55P03 on the competing transaction and null system attribution.

A04 changed apps/collab-server/src/version-authority.ts assertVersionActor (transactional lockAccessRevision before fresh rights), snapshot-service.ts priorOperation (document FOR SHARE before revision), publishSnapshot and room-manager.ts finalizeRoom (use known writer or null). No migration. Unattributed session-end retries now expect null. Drain in-flight older writers before switching builds. Older historical rows are untouched. If rollback is needed disable checkpoint/restore commands and preserve staged objects.

One test launch timed out in permission review before execution. Retry completed 8/10 with 27 filtered in 9.75 s. Both archive tests expected Conflicting snapshot, but withDocumentLock denies before replay. Assert VersionDenied and exercise revocation after a successful object upload too. `undefined` passed 39/39 in 11.13 s. pnpm typecheck --force 24/24 in 13.968 s. pnpm test:security 34/34 in 17.47 s. Chrome two-tab real editor smoke via PHASE_2_FINAL_REPORT.md passed. Browser fixture exercises collaboration, not the history panel. Checkpoint and restore ordering exercised via service, API and database tests. git diff --check passed with LF warnings.

A04 first full pnpm test 1029/1030 in 262.70 s. apps/collab-server/src/snapshot-service.test.ts:136 “triggers snapshot persistence and session-end version checkpoint on room shutdown” expected the disconnecting participant as writer without recording an edit identity. Updated the test to require writer 201 when 202 leaves last, alongside the new null-writer integration cases. pnpm test apps/collab-server/src/snapshot-service.test.ts 10/10 in 1.08 s. pnpm typecheck --force 24/24 in 13.672 s. Distributed-room 7/7 and live-revocation 19/19 passed in first full run.

A04 verified. pnpm test 1030/1030 across 100 files in 444.98 s. No skips, timeouts or setup failures. Distributed-room 7 and live-revocation 19 passed, local 101-editor p95 13.27 ms. No SQL changes.

### A05 · 28 December

Budget service returned null. Owner chose operator-only account disable in PostgreSQL with atomic termination and blocked login, and rolling refresh lifetime. No new public endpoint. Begin with logout regression evidence.

Red on A04. pnpm exec vitest run tests/integration/auth-flow.test.ts -t 'across two devices' 3 failed, 8 filtered in 12.19 s. Logout-current, logout-all and reuse each produced “expected 401 Unauthorized, got 200 OK” for an already issued access token. packages/auth/src/tokens.ts only revokes refresh rows and apps/api-server/src/middleware/auth.ts only verifies the JWT. No auth_sessions table or disabled column in 0022.

A05 partial. 0023_auth_sessions.sql SHA-256 50E6B95E2BE2BA12758C0D3D881AE34B2A7B645F6E632B0C98D7F0B42E03345D. Disposable rehearsal initially failed “permission denied to set parameter app.is_system” on restricted migration. Replaced definition-time GUC with transaction-local save/restore inside disable trigger before adoption. Repeated clean pnpm db:migrate 23. Populated 22 rollback removed new table, two parallel runMigrations and pnpm db:migrate repeat reached 23 once, workspace count one and old checksum de8e28fa33af840672b79230adddc6dc unchanged. Temporary migrator owned users and had refresh SELECT/UPDATE. Pinned knowledge_test pnpm db:migrate 22 → 23. Prior ledger 927ad9817d585bfcef24eef8b4757eb7 unchanged, 4420 users, 3009 refresh rows, 1796 workspaces, 3448 documents and 15663 events preserved. No legacy session backfill. Block admissions and require reauthentication on rollback, never reactivate old credentials.

Partial files include packages/database/src/{types,index,session}.ts, packages/auth/src/{login,tokens}.ts, apps/api-server/src/{middleware/auth,routes/auth}.ts and tests/integration/auth-flow.test.ts. HTTP enforcement in progress. WS, live proof, browser, offboarding and regression gates pending.

HTTP and token checks pnpm test tests/integration/auth-flow.test.ts tests/integration/token-rotation.test.ts packages/auth/src/__tests__/auth.test.ts 18/18 in 7.35 s. pnpm typecheck --force 24/24 in 14.617 s. Red `pnpm exec vitest run tests/integration/live-revocation.test.ts -t 'session cutoff'` 2 failed, 19 filtered in 6.36 s. Pending ticket upgraded with 101 after logout, expected 401/403 in idle and active cases.

A05 coordination. API ws-ticket.ts and middleware/rls.ts propagate family plus access deadline through scoped-db.ts, document-service.ts and document-version-service.ts. Collaboration ticket-verifier.ts, server.ts, access-dispatch.ts, live-edit.ts, version-authority.ts, cluster.ts and room-manager.ts recheck session and bind handles. Tests/integration live-revocation + ws-fail-closed 25/25 in 23.66 s. Two-tab Chrome passed. pnpm typecheck --force 24/24 in 12.698 s, pnpm test:security 34/34 in 14.47 s. First pnpm test 1034/1037 in 242.62 s. Two invitation-api.test.ts rate-limited creation/resend cases expected no withUserContext, got two. Moved invitation router ahead of workspace-wide auth and rate limit by signed subject before full session check. document-service.test.ts title and content update returned Live edit rejected with no session. Now assert that 403 and provide sessionScope(token) for authorized edit.

Test fixture changes include fixtures/{session,recovery-writer}.ts, distributed-room, document-versions, version-checkpoint-permissions-bugfix, invitation-api and redis-failure-rate-limit. Use valid sessions for protected service calls. auth-flow now retains latest refresh cookie and checks operator disablement, renewal, expiry, legacy token, gate outage and two devices. `pnpm test tests/integration/invitation-api.test.ts tests/integration/document-service.test.ts tests/integration/auth-flow.test.ts tests/integration/email-verification.test.ts` passed 96/96 in 22.81 s. Uncached typecheck 24/24 in 13.724 s and security 34/34 in 13.70 s before tests/security/session-cutoff.test.ts. Final S F pending.

A05 verified. Mandatory DB pnpm test:security 36/36 in 14.65 s, including admission isolation and rotation race. pnpm test 1039/1039 across 101 files in 245.27 s. No skips, setup failures or timeouts. Distributed and live tests passed. 101-editor p95 19.10 ms. git diff --check passed. Existing AuthContext already clears local state, Chrome fixture passed. No production role provisioning or ingress change. Operator updates users.disabled with a privileged identity, no API control. No new login until re-enabled. Earlier refresh rows without session records cannot rotate.

### A06 · 28 December

Budget service returned null. Inspect SyncStep2 and persistence handling in apps/web/src/lib/collab-provider.ts. Reproduce before implementation.

A06 red. pnpm test apps/web/src/__tests__/offline-read.test.ts 2 failed, 7 passed in 0.752 s. Mock socket delivered pending-save then SyncStep2 and triggered 1 cache callback instead of 0. Remote deletion followed by stale/missing proof and next-generation confirmation triggered 3 callbacks instead of 1.

A06 added optional SHA-256 digest to revision-aware persisted frames. apps/collab-server/src/snapshot-service.ts records loaded immutable bytes, verified initial SQL/legacy hydration or staged bytes after publication. room-manager.ts and server.ts deliver the digest on acknowledgement and after sync. apps/web/src/lib/collab-provider.ts verifies detached candidate bytes before onConfirmed, ignores stale work. read-cache.ts isolates prior unverified read:v1 stores and checks superseded writes. Old servers, unavailable browser crypto or unmatched state give no new offline copy. Roll back browser/server together, disable offline display if incompatible.

pnpm test apps/web/src/__tests__/offline-read.test.ts apps/web/src/__tests__/collaboration.test.ts passed 37/37 in 2.04 s. Chrome smoke passed. Initial typecheck failed web TS2802 on test-only typed-array spreads, corrected with Array.from for existing ES5 target. pnpm exec vitest run tests/integration/live-revocation.test.ts -t 'blocked PUT' passed 1 in 6.10 s, 21 filtered. Viewer joined during a stalled recovery write and received the later edit before it was durable. No offline copy until next save, then exact MinIO object match.

A06 forced typecheck 24/24 in 12.86 s. Mandatory pnpm test:security 36/36 in 16.61 s. First pnpm test 1041/1042 in 241.71 s. tests/integration/live-revocation.test.ts “invalidates idle sockets on both processes and rejects pre-change tickets after regrant” expected 200, got 429 Too Many Requests. Added viewer was sharing the existing cohort's per-IP allowance. Give the additional viewer a distinct simulated network and preserve actual server limits.

A06 verified. pnpm test tests/integration/live-revocation.test.ts 22/22 in 14.69 s and pnpm test 1042/1042 in 242.71 s. No skips, timeouts or setup failures. git diff --check passed. Old cached bodies are retired without importing them. Confirmed-byte verification requires Web Crypto, otherwise offline cache population is disabled.

### A07 · 28 December

No numerical budget available. Reproduce continuous editing without a quiet interval.

Red `pnpm exec vitest run tests/integration/cross-instance-fencing.test.ts -t '60 seconds of continuous'`, 1 failed 30 filtered in 61.71 s. 296 edits every 200 ms, only one PUT at final flush. Gap 60201 ms exceeded 5000 ms, oldest outstanding age 60165 ms.

room-manager.ts uses one monotonic burst deadline of 4 s within the existing debounce, leaving 1 s for healthy acquisition. Existing queue serializes saves. Retry cancels superseded debounce. No new numbered history or SQL. Slow-save unit initially failed 1/12 “expected null to be 40” because Vitest's default fake timers left performance.now real. Explicit fake performance and timers passed pnpm test apps/collab-server/src/__tests__/collab-persistence-failures.test.ts 12/12 in 1.77 s. Repeated focused 60 s case passed 1 in 61.58 s, 30 filtered. 295 edits and 15 PUTs, max gap 4082 ms, oldest observed outstanding edit 3883 ms, exact final recovery bytes and version 0. Forced typecheck 24/24 in 12.912 s, Chrome smoke and diff check passed. Drain before reverting scheduling changes.

A07 verified. pnpm test 1044/1044 across 101 files in 292.51 s. No skips, timeouts or setup failures. Continuous 295 edits, 15 PUTs, max gap 4099.53 ms and max observed outstanding age 3892 ms. 101-editor p95 6.61 ms.

### A08 · 28 December

Budget API null. Start R3 investigation with real restore races and review UI retry behavior.

Red `pnpm exec vitest run tests/integration/live-revocation.test.ts apps/web/src/__tests__/document-editor.test.ts -t 'admitted draft|ambiguous'` 3 failed 29 filtered in 7.60 s. Prior recovery bytes did not match the admitted draft, room sequence advanced to 3 instead of staying 2 during staging, idle socket remained OPEN instead of CLOSED. Both browser calls had null Idempotency-Key.

A08 focused retest 3 passed 29 filtered in 6.62 s. Broader `pnpm exec vitest run apps/collab-server/src/collab-restore.test.ts tests/integration/cross-instance-fencing.test.ts tests/integration/document-versions.test.ts tests/integration/t4-remediation-round2.test.ts apps/web/src/__tests__/document-editor-redesign.test.ts -t 'restore|restor|rehydrates|version'` initially 4 failed, 50 passed and 44 filtered. Conflicting plaintext after fresh hydration came from classifying a deleted Y.Text item as XML. An injected internal edit during pre-save now aborts and stays dirty. Two socket assertions reflected prior disconnect semantics. Preserve 4009 Document superseded and verify pre-commit waits, post-commit retirement and fresh hydration. Repeated 54 passed 44 filtered in 11.71 s. Forced typecheck 24/24 in 13.795 s.

Further red `pnpm exec vitest run tests/integration/cross-instance-fencing.test.ts -t 'lost restore commit'` 1 failed 31 filtered in 1.58 s. Commit returned an injected lost reply. Expected old room undefined, received live pre-restore room after committed head moved.

A08 room-manager.ts pauses admission with server.ts, saves admitted state under the same lease, checks sequence, publishes, closes prior peers and retires the room. Unknown commit outcomes require the same epoch to resume. Snapshot-service skips deleted leading structs. web/src/lib/api.ts holds pending UUIDs per endpoint in authenticated tab memory, clears after success or definitive rejection, and suppresses concurrent duplicate intents. VersionHistoryPanel.tsx confirms both paths and warns about pending edits. Browser reload loses in-memory retry IDs. Check history before repeating after reload. No schema change. Freeze restore and drain old rooms before rollback.

Lost-reply test passed 1 in 1.71 s, 31 filtered. Real two-tab Chrome fixture now exercises live PATCH, two numbered checkpoints, preview, warning, confirmed restore, fresh sync and three total history rows. Passed. pnpm test tests/integration/live-revocation.test.ts initially 21/23 in 14.90 s. Shared synthetic IP hit 429 and 101-editor p95 205.79 ms exceeded 150 ms with peak event-loop delay 16.23 ms. Preserve outlier for A15. Isolated the two new restore peers on a separate simulated IP. Repeated 23/23 in 14.54 s, p95 6.67 ms. Independent pnpm exec vitest run tests/integration/live-revocation.test.ts -t '101 live editors' passed 1 in 9.87 s (22 filtered), p95 7.77 ms. No threshold change. pnpm typecheck --force 24/24 in 13.784 s, mandatory security 36/36 in 16.40 s. git diff --check passed.

A08 full pnpm test 1048/1048 across 101 files in 298.59 s. All gates passed. A09 budget check returned no numeric quota.

## A09 · 28 December 2026

Local pg-boss 9 send before start returned null. No worker running. pnpm exec vitest run tests/integration/phase5-e2e.test.ts packages/config/src/env.test.ts -t 'reconciles stranded|explicit SMTP' failed both in 2.96 s, 32 filtered. SMTP false became true. A revoked first row left zero jobs in a batch of one. pnpm test apps/workers/src/__tests__/send-invitation-email.test.ts failed 2 of 18 in 803 ms. Lost DATA reply rethrown and obsolete token marked current row failed. Owner selected manual review for known uncertainty and automatic crash takeover.

A09 producer-only pg-boss startup before API and collab listeners, stop after drain, graceful worker stop and required schedule. No embedding or AI subscriptions. Commit survives queue outage. Null invitation IDs remain unconfirmed with encrypted queued state. Reconciliation filters before limiting and rotates candidates, with token-conditional updates. Manual holds use permanently_failed and SMTP_OUTCOME_UNKNOWN after lost DATA replies or a failed acceptance write. A crash or inability to persist even the hold can still duplicate mail on lease takeover. No migration. Pause issuance and retain queue, claims and decryption keys for rollback.

pnpm test packages/config/src/env.test.ts apps/workers/src/__tests__ tests/integration/phase5-e2e.test.ts tests/integration/workspace-invitations.test.ts apps/api-server/src/__tests__/invitation-service.unit.test.ts packages/email/src/__tests__/crypto.test.ts initially 127/128 in 13.56 s. Immediate repeated reconciliation expected one skip, got zero because updated queue time made it ineligible. Test now asserts the quiet window then ages the candidate between stale sweeps. Added provider-write and key rotation coverage. Repeat 130/130 in 13.33 s. pnpm exec vitest run tests/integration/cross-instance-fencing.test.ts -t 'real index job' 1 passed, 32 filtered in 2.61 s. Real PostgreSQL producer jobs verified before consumption, restart retained singleton, committed snapshot survived enqueue rejection. pnpm typecheck --force 24/24 twice (12.366 s and 12.526 s). git diff --check passed. Security and full pending.

A09 mandatory pnpm test:security passed 36/36 across 13 files in 14.41 s. pnpm test passed 1054/1054 across 101 files in 296.59 s. A10 budget check exposed no numerical quota.

## A10 · 28 December 2026

pnpm test tests/integration/core-health.test.ts scripts/scripts.test.ts failed 7 of 9 before changes. Real core-only API 503, private-address disclosed, liveness 404, an inaccessible versions bucket reported healthy, unsafe admission 200, producer-only worker check true, script missing API_PORT default 3002.

A10 same command 9/9 in 5.12 s then 11/11 in 5.78 s with Git Bash against real loopback listeners and simulated dependency failure (curl exit 22), plus readiness and liveness during drain. Uncached typecheck 24/24 twice in 12.17 and 12.658 s. git diff --check passed. API and collaboration /health/live is independent. /health uses the shared two-second deadline with coalesced outstanding requests. Bucket HEAD checks visibility, not ongoing write access. Worker health requires registered schedule and consumers. scripts/health-check.sh --optional adds local diagnostics. No SQL. Roll back probe routing with apps. Full pending.

A10 pnpm test passed 1063/1063 across 102 files in 304.15 s. A11 quota check showed no numeric balance.

## A11 · 28 December 2026

Initial gate on the A10 working tree. pnpm lint exited 2 after 2.387 s, 0/4 tasks successful. ESLint couldn't find the plugin "@typescript-eslint/eslint-plugin" in .eslintrc.js. Both that plugin and @typescript-eslint/parser are absent from root package.json, pnpm-lock.yaml and local node_modules/.pnpm. Installing them requires explicit exception to the existing-dependencies constraint. pnpm build in production mode exited 0 with 14 tasks (10 cached) in 31.417 s despite web:build reporting the missing plugin. This is not a clean build pass. No lint rules suppressed.

Git inventory shows both shell scripts mode 100644 and CI executes them directly. CI omits REQUIRE_DB, build, lint and browser gates. No tracked Dockerfiles or dockerignore. Docker Linux x86_64 with buildx 0.36.1, local infrastructure images only. docker buildx imagetools inspect node:22.18.0-bookworm-slim returned index sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e. Manifest inspection only. No image build, scan, release or deployment yet.

pnpm build --force in production mode exited 0 in 26.617 s (14/14 uncached). The same ESLint plugin load failure appears at line 83 of $env:TEMP/skp-a11force.log. Existing Windows installation only. git diff --check passed. No implementation changes in A11 yet. G S F P W remain open. Last verified checkpoint A10. A12–A15 await A11.

### A11 resume · 29 December 2026

Same HEAD and A10 changes, no staged files. PostgreSQL 23/23 migrations, runtime knowledge_app and migration app on knowledge_test. Redis PONG, both buckets HTTP 200. Owner approved lint tools. pnpm add -DwE --ignore-scripts @typescript-eslint/parser@8.46.4 @typescript-eslint/eslint-plugin@8.46.4 added 24 packages, 2 direct and 266 lock lines. Node 22.18, ESLint 8.57.1 and TS 5.9.3 satisfy peer ranges. pnpm lint now exited 1, direct ESLint on apps/*/src TS and TSX showed 300 errors in 51 files. Correcting reported diagnostics and mock boundaries, no rule changes. Intermediate typechecks failed in application types and partial fixtures. pnpm lint passed 4/4 in 4.274 s after corrections, Next plugin advisory remains.

pnpm typecheck --force --continue 24/24 in 13.396 s and production pnpm build --force 14/14 in 35.383 s. First clean Docker Linux API image built from allowlisted context. pnpm test tests/integration/edge-readiness.test.ts tests/integration/redis-failure-rate-limit.test.ts initially 4 failed, 5 passed. Corrected test-only Express resolution via API package. pnpm test tests/integration/edge-readiness.test.ts repeated 4/5 failed. HTTP foreign origin returned 200, configured hop untrusted, missing Redis TTL stayed -1, foreign WS reached ticket check 401. JSON size already returned 413. WS server had no explicit payload cap.

A11 edge and Redis denial retest passed 9/9 in 3.38 s. Two-tab Chrome passed after binding WEB_APP_URL to its temporary listener. Its in-process queue is offline (four warnings), separately covered by image probes. pnpm test apps 524/524 in 51.43 s. pnpm test packages/config/src/env.test.ts red 1/16 missing per-process validation then 16/16 in 399 ms. Typecheck forced 24/24 in 14.043 s. pnpm lint --force 4/4 in 4.128 s, mandatory security 36/36 in 17.29 s. Git Bash syntax passed. CI changes are local only. No hosted runner invoked.

Linux Docker build from allowlist without host dist, dependencies or env files used frozen lockfile SHA256 697dc85bd70f0b6e3f519fa16e6d3688aad8c599b5cbf9602159eae67db0f555. scripts/build-images.sh produced local node-user images (SHA256 prefix and reported bytes) api-server 8033bb076304 89429170, collab-server 186775cf49f5 83429966, workers 3299d18e5dab 87109909, web f9a6013a2ba3 197755751. Offline CVE qualification unresolved. No local Grype or Trivy and no remote sharing of private image inventory. Node 22.18.0, pnpm 9.0.0, ESLint 8.57.1 EOL, Next 14.2.35. Review before release.

node scripts/smoke-images.cjs twice timed out waiting for collaboration after all 23 migrations. pg-boss CREATE SCHEMA IF NOT EXISTS requires database CREATE even with 0014. scripts/bootstrap-jobs.cjs runs pg-boss initialization once with the migration identity before runtime. No changes to SQL or runtime grants. Fresh isolated repeat passed all four images, 23 migrations, denied runtime database CREATE, worker schedule, Next rewrite, JWT and ticketed upgrade, private exclusion. This does not certify private cross-container command routing or production TLS. Temp network has no egress. No AI, distributed deployment or external delivery. Rollback withdraw local set together.

A11 full first run 1067/1069 in 311.31 s. tests/integration/ws-fail-closed.test.ts startup cases for API and collaboration hit migration credential denial before reused-key checks. Empty URL instead failed URL validation and undefined reloaded ambient .env. Production NODE_ENV now skips dotenv. Fixture supplies explicit synthetic settings independent of host environment. Repeated pnpm test tests/integration/ws-fail-closed.test.ts 4/4 in 5.17 s with original assertions. Uncached typecheck 24/24 in 15.384 s. Image smoke with credential metadata checks and SIGTERM drain passed. Refining runtime dependency install to use the original frozen lock offline inside each bundle.

A11 isolated image build and smoke repeated with frozen offline runtime installation. API 070a5ce1c790 215123341 bytes, collaboration 3af7025ec676 215114401, workers 0f5d290c684a 215090278, web 3ec5a3063ba3 216542776. Linux lint/build, all 23 migrations, no image env credentials or app-root .env, nonroot, schedule, API and WS passed and drain explicitly confirmed. No source secrets supplied to build. Mandatory security 36/36 in 22.93 s. git diff --check passed.

Full second run overlapping Docker build failed 8 of 1069 (103 files, 774.13 s, skp-a11full2.log). Free memory sampled at 234 MiB. cross-instance-fencing continuous recovery gap 7087.10 ms >5000, distributed-room partition retention expected true got false, live-revocation blocked PUT viewer expected later captured got empty, 101-editor p95 152.59 ms >150. 5000 ms timeouts on document-versions newest first, email-verification registration challenge, jwt-staleness removed membership and phase5-e2e shareable acceptance. No exclusions or timeout changes. Avoid concurrent build and measurement. Keep these adverse results for A15. Repeat without concurrent image work in skp-a11full3.log.

A11 isolated pnpm test 1069/1069 in 103 files, 310.02 s. 101 sockets p95 7.05 ms, event loop peak 16.02 ms. Eight load-associated failures absent in this run. No proof of root cause or loaded SLA. No numeric budget exposed for A12.

## A12 · 29 December 2026

pnpm test apps/web/src/__tests__/document-persistence.test.ts apps/web/src/__tests__/document-editor-redesign.test.ts apps/web/src/__tests__/manage-members.test.ts apps/web/src/__tests__/manage-members-redesign.test.ts initially 5 failed of 86 in 9.44 s then 8 failed of 87 in 9.31 s. Failed title did not block unload, pending checkpoint enabled, missing ACL appeared empty, provider acceptance and retry shown as sent. Two-tab Chrome fixture with first successful restore response discarded failed at ambiguous restore guidance.

Title retry, unload guard, checkpoint gating, ambiguous restore retry, ACL reload and provider acceptance changes. Focus + lifecycle and permissions 115/115 in 14.71 s. Two-tab Chrome dropped the first committed restore response, reused the operation ID on retry and confirmed three history rows total. Uncached typecheck 24/24 16.344 s, production build 14/14 34.752 s. New scripts/browser-ui.cjs runs built Next using loopback, temporary browser profile and in-memory transport. First fixture looked in a different mock transport. After connecting the test inbox, /verify-email POST 200 then 409 reproduced twice. AuthProvider account remount caused double consumption. pnpm test apps/web/src/__tests__/auth-onboarding-redesign.test.ts red 1/28 then 28/28 after waiting for auth loading to finish.

Compiled UI and A12 gates. Reran production pnpm build --force 14/14 in 27.206 s. node scripts/browser-ui.cjs passed real Next registration, one mock verification 200, workspace and document creation, body/title edits, checkpoint, history, ACL, reload, shareable invitation, logout and sign-in. Two-tab Chrome verified reconnection, offline retention, denied write, access downgrade and response loss. Full test suite covers membership, hierarchy, user switching, conflicting edits, permission revocation, access expiry, retry, and invitation failure paths. Not every exceptional path was driven manually on the production bundle. No real email or deployed UAT. pnpm lint --force 4/4 3.689 s, pnpm typecheck --force 24/24 15.408 s, mandatory security 36/36 in 21.20 s, pnpm test 1072/1072 in 103 files 341.04 s. git diff --check clean. Keep matching browser/API versions on rollback.

Rebuilt web image 4c4d0ce69257, node scripts/smoke-images.cjs passed migration, four images, rewrite, WS, private listener and drain. No numeric quota exposed.

## A13 · 29 December 2026

node scripts/recovery-drill.cjs on A12 tree returned MODULE_NOT_FOUND. scripts/ contains no paired recovery tooling.

scripts/smoke-images.cjs now exposes its isolated network fixture. scripts/recovery-drill.cjs and recovery-fixture.cjs use only synthetic one-shot processes, no host endpoints, mail or workers. pnpm test scripts/recovery-drill.test.ts 2/2 0.438 s. First drill stopped on Ambiguous legacy recovery plaintext because the synthetic mutable object's text differed from SQL. Corrected fixture and verified effective owner and viewer authorization before and after.

node scripts/recovery-drill.cjs passed. SQL cut 2026-12-29 11:12:46 UTC, LSN 0/1AB7E38, manifest SHA256 4fd48a9cb17e0fd517652a3e785285d6e4bf0e2f58ec897207d0d5529e0f8567, generation 3, 8 objects, 5 referenced plus protected candidate and old uploads. Missing legacy object, corrupt current bytes, ledger mismatch and nonempty SQL and object targets refused. Verified hashes and lengths, fencing metadata, formatted Yjs and SQL plaintext, audit-based restore replay, ACL, claim, queue and version sequence 1–5 with clean Redis. Final generation 5 after save, restore and fresh process. Original state rechecked. Timed fixture through restart 14609 ms excluding container setup. No new SQL. Same disposable PG cluster and existing roles, fresh database and separate tmpfs object store. In-memory manifest and payloads for this known fixture only. Ledger stores names and times, SQL hashes from checkout. No live export, production restore qualification, off-host storage, WAL or RPO/RTO claim. Abandon a failed destination and rerun fresh.

A13 pnpm lint --force 4/4 3.966 s, pnpm typecheck --force 24/24 15.882 s, mandatory security 36/36 16.43 s, pnpm test 1074/1074 in 104 files 298.94 s. git diff --check clean. No numeric quota exposed.

## A14 · 29 December 2026

pnpm test apps/api-server/src/__tests__/error-handler.test.ts apps/workers/src/__tests__/worker-error-logging.test.ts initially 2 failed of 17 in 2.28 s. API error logs contained query, untrusted request ID and raw DB exception. Worker failure emitted exception content with a synthetic ticket. No bounded internal samples existed. Added allowlisted aggregate counters and durations, restricted failure logging, reconnect counter and image log checks. Focus and gates pending.

A14 focus 124/124 91.91 s via pnpm test apps/api-server/src/__tests__/error-handler.test.ts apps/workers/src/__tests__/worker-error-logging.test.ts apps/web/src/__tests__/collaboration.test.ts tests/integration/core-health.test.ts tests/integration/cross-instance-fencing.test.ts apps/collab-server/src/collab-write-enforcement.test.ts tests/integration/invitation-api.test.ts. Includes a real pool wait, blocked save and SIGTERM, queue failure, recovery, denied frames, retry counts, redaction, reconnect and permission checks. pnpm lint --force 4/4 3.681 s, pnpm typecheck --force 24/24 13.588 s, mandatory security 36/36 14.36 s, pnpm test 1076/1076 in 104 files 296.41 s. git diff --check clean.

packages/config/src/metrics.ts uses a closed signal list with count, total, last and max. API, collaboration and worker entrypoints report at startup, every 15 s and shutdown. No public diagnostic route. Ms denotes milliseconds, Bytes denotes bytes, otherwise events and sampled counts. transactionStartMs includes pool acquisition and BEGIN. loopDelayMs is interval drift. saveAckMs is the time from first dirty update to full catch-up. Reconnect count is local to each provider. Propagation timing is captured by the test observer in A15. In-memory samples reset after logging and may be lost on crash. No production alerting, distributed qualification, queue depth collector, host monitoring, archive or SLA claims. Revert reporters together and retain redaction if instrumentation fails.

A14 rebuilt four images with bash scripts/build-images.sh and ran node scripts/smoke-images.cjs. All four logs checked for synthetic credentials, document title, invitation path canary, bearer and ticket URL. Three reporters present, 23 clean migrations, API, WS, private listener and drain passed. No numeric quota exposed.

## A15 · 29 December 2026

pnpm exec vitest run tests/integration/live-revocation.test.ts -t '101 live editors' initially p95 23.99 ms but failed the new propagationMs check (expected undefined to be 101, 1 failed and 22 filtered, 14.25 s). Initial fixture only timed insert frames. Extended observer, HTTP admission, control workspace, cold child, SQL and object checks. Three sequential runs of same command, one test selected, 22 intentionally filtered per run. 101 editor sockets using a single seeded editor identity, separate real HTTP owner observer, another real socket on a different workspace and rejected workspace mismatch. Real upgrade checks still apply. One 5 ms paced insertion per editor. Monotonic performance.now from send to matched observer callback. Duplicate, missing or unmatched samples fail. Cold process independently opens persisted state after all peers retire.

| IST | free MiB | p50 ms | p95 ms | p99 ms | peak loop ms | dirty through ack ms | run s |
|---|---|---|---|---|---|---|---|
| 17:11:09 | 2185 | 18.22 | 28.80 | 29.95 | 16.32 | 1026.79 | 12.77 |
| 17:11:27 | 2207 | 17.18 | 27.74 | 28.97 | 26.82 | 976.01 | 12.78 |
| 17:11:46 | 2135 | 7.78 | 10.51 | 12.56 | 14.22 | 812.91 | 10.15 |

Windows 10.0.26300, i7-12700H, 20 logical processors, 16011 MiB RAM, Node 22.18.0, Docker Desktop core stack, no concurrent builds. Each run 101 matches, zero drops, p95 below 150 ms, separate delete-only and bold controls, awareness received, unrelated workspace saw no frames, persistence sequence 103, final cold generation 2. A08 and A11 adverse observations retained above. These runs isolate builds and per-IP quota traffic. They do not explain every outlier or qualify performance under host pressure.

Final local gates. pnpm lint --force 4/4 4.168 s, pnpm typecheck --force 24/24 15.005 s, mandatory pnpm test:security 36/36 17.54 s and pnpm test 1076/1076 across 104 files in 441.88 s. Zero skips, failed setup or timeouts. Historical 995/29/24. Distributed 7/7, live 23/23, cross-instance 33/33. Full-run p95 57.37 ms with 101 matches and no drops. 60 s continuous recovery, 295 edits, 15 PUTs, max gap 4172.40 ms and max age 4243.01 ms. Production pnpm build --force 14/14 49.701 s. node scripts/browser-ui.cjs and two-tab Chrome passed. Four expected in-process queue warnings in browser harness. No image inputs changed since A14, image IDs verified by inspection. Final node scripts/recovery-drill.cjs passed in 19007 ms with matched generation 3 and final generation 5. PostgreSQL roles and 23 IDs rechecked, Redis PONG, both buckets 200. git diff --check clean. No staged changes.

**Engineering exit reached locally.** [Final evidence, hashes, limitations and recovery transcript](PHASE_3A_FINAL_REPORT.md). Candidate SHA256 268b1f3e4a8d1550c06a8f404694af20a9c7c2a1dde2187793b05ddd6f68a934. No partial workstream. All 3B gates remain open including vulnerability assessment, deployed UAT and performance qualification. Preserve the working tree. No automatic commit, release or product work.

**Owner approval recorded on 29 December 2026.** The 410-path fingerprint matched the verified candidate above. Only the decision, progress and handoff records changed for this approval. The A15 verification results stand.
