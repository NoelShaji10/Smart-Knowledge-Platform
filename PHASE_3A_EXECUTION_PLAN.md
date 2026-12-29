# Phase 3A · Autonomous engineering execution plan

28 December 2026 · Approved for sequential implementation · See PHASE_3_PROGRESS.md for status

**Exit objective.** Produce a locally reproducible collaboration platform with verified authorization, durability, worker delivery, packaging, recovery and telemetry. Subsequent product development can be authorized independently of [3B](PHASE_3B_RELEASE_CHECKLIST.md). No production provisioning, real delivery, extended soak, operational SLA, staffing or release sign-off is required here.

## Operating contract

1. Read AGENTS.md, PRD.md, docs/ARCHITECTURE.md, PHASE_2_DECISIONS.md, [roadmap](PHASE_3_IMPLEMENTATION_PLAN.md), this file, [decisions](PHASE_3_DECISIONS_REQUIRED.md), [progress](PHASE_3_PROGRESS.md) and [handoff](PHASE_3_HANDOFF.md). Compare HEAD, tracked and untracked changes, actual migrations and evidence with the last checkpoint. Preserve existing work. Check execution budget if exposed. Split work into safe checkpoints when necessary.
2. Execute A01 → A15. Every row depends on the preceding verified checkpoint. Additional technical dependencies appear below. Start the next row automatically after passing and recording the current one. Do not wait for routine approval. Stop at a genuine unresolved architectural choice, unsafe target or unexplained failed gate after bounded diagnosis. Only dependent design changes wait for the named decision. Collect independent evidence within the current row while waiting.
3. For every suspected defect, first reproduce on the existing path with a failing regression, actual error and expected outcome. For missing tooling first demonstrate the missing capability or failing contract. Record revision, fixture, exact command and red result before a minimal correction. If unreproduced, investigate bounded alternatives, retain a characterization test and document why evidence resolves the concern. Never claim a fix or close an unresolved security/durability gate on an inconclusive run.
4. Use existing dependencies, typed Kysely, additive SQL only, and the [Phase 2 test setup](PHASE_2_HANDOFF.md). Verify localhost:5433/knowledge_test, knowledge_app runtime, separate migration role, Redis DB 1, local MinIO and mock email before writes. Use independent synthetic IDs and disposable clean targets for destructive failure simulations and restores. Never overwrite a live or existing test database, reset data, remove volumes, rewrite applied SQL, expose secrets, commit, push or deploy. No automatic object deletion.
5. At every checkpoint save changes, inspect actual diff including new files, record commands/counts, skipped or filtered cases, timings, residuals and rollback. Update the three persistent records even after failure or interruption. Resume at the first unverified operation. Do not repeat valid completed work unless affected by a change. End after A15 with an engineering report and explicit open 3B status.

## Gate definitions

All rows require **G** plus the indicated checks. Run affected checks again after corrections. Commands are for later execution only. Set `$env:REQUIRE_DB = '1'` in the pinned PowerShell process for all DB suites.

- **G** · Run named focused cases using `pnpm test <paths>`, then `pnpm typecheck --force` and `git diff --check`. Inspect new artifacts and confirm no unrelated changes. For A01 record inherited failures as owned baseline issues. A01 may advance with a documented missing build or packaging capability assigned to A11, never with an unexplained regression.
- **S** · `pnpm test:security` with mandatory DB setup, real runtime-role and cross-tenant assertions. **F** · `pnpm test` in full, mandatory for every schema, shared security or cross-service change. No unexplained skips, timeouts, setup failures, bypassed assertions or lowered thresholds.
- **M** · Allocate the next unused additive SQL filename only after inspecting the ledger. Rehearse rollback of the new SQL on a disposable populated copy, then `pnpm db:migrate` on clean and upgraded isolated targets. Verify grants, preserved row counts, checksums, ledger, concurrent runner serialization and a no-op repeat. No automatic down migration. M always includes S and F.
- **W** · Run T/distributed-room.test.ts and T/live-revocation.test.ts, and the two-tab Chrome fixture using the command in PHASE_2_FINAL_REPORT.md. Run applicable flows against the actual local UI too. Test-only processes do not enable distributed deployment.
- **P** · Clean pinned production build, `pnpm lint`, `pnpm build`, local image builds and smoke tests with ephemeral test secrets and no external delivery. No publishing. Use the Phase 2 historical counts for comparison only.

Paths use A = apps/api-server/src, C = apps/collab-server/src, W = apps/web/src, Pkg = packages, T = tests/integration. Proposed tests extend the named files or add focused siblings. Unless stated, no migration is required.

## A01 · Establish the actual candidate

- **Inputs and scope.** Start here. Review `git status --short -uall`, HEAD, `git diff --stat c6cbf301 HEAD`, the roadmap Appendix A, PHASE_2_FINAL_REPORT.md, pnpm-lock.yaml, turbo.json and migration inventory against the actual tree. The December 28 pre-plan tree was clean at a3a7a07.
- **Regression and acceptance.** Compare tracked manifests against a clean export, including fixtures and 0016–0020. Detect omitted files, environment leaks, stale dist dependencies and ledger drift. Record runtime versions, image identities, migration hashes and repeatable baseline commands. Require a complete source manifest and classified baseline.
- **G S F.** No SQL. Rollback discards only a disposable export. Preserve the original tree and all evidence.

## A02 · Restrict the migration ledger

- **Depends on A01.** Inspect Pkg/database/src/{migrate,client}.ts, migrations 0004 and 0018 and tests/security/real-role-rls.test.ts. Check effective privileges and ownership before changing grants. Separate bootstrap, migration, runtime and backup capabilities.
- **Regression and acceptance.** In an isolated transaction prove the ordinary role's current ledger access. After an additive ACL migration runtime cannot insert, update, delete, truncate, own or alter the ledger. Migration identity still serializes upgrades. Backup reads use explicit grants. Verify audit partitions and pg-boss still function.
- **G M.** Roll forward to repair narrowly scoped grants. Stop promotion on ownership drift. Never restore broad runtime DML as rollback.

## A03 · Protect restore epochs

- **Depends on A02.** Inspect 0017 document insert policy and guard_document_change, 0020, Pkg/database/src/types.ts and C/snapshot-service.ts publication. Add a separate forward migration covering inserts and transitions.
- **Regression and acceptance.** Extend T/document-authority.test.ts and T/cross-instance-fencing.test.ts. Test allowed user-context creates at zero and denied nonzero inserts and epoch edits for every role. A catalog grant alone cannot establish a successful write. Check ordinary edits leave epoch unchanged, authorized restore increments once and failed/replayed restores never advance it.
- **G M W.** Preserve existing epochs and compatible readers. Freeze restores on mismatch and repair forward.

## A04 · Serialize version authorization and publication

- **Depends on A03.** C/{version-authority,snapshot-service,room-manager,live-edit}.ts, Pkg/database/src/{document-access,audit}.ts and A/lib/document-version-service.ts. Review lock ordering against 0019 and audit attribution under R2.
- **Regression and acceptance.** Extend T/version-checkpoint-permissions-bugfix.test.ts and T/audit-coverage.test.ts with deterministic two-transaction barriers before upload, at final authorization, before commit and on replay. Revoke membership, change role, restrict document and archive. Establish one ordering point with the current actor and workspace. A revocation ordered first prevents publication and protected replay. A publication ordered first remains correctly audited. No stale success, duplicate event, deadlock or pointer move on denial.
- **G S F W.** Expect existing revision primitives and no SQL. Obtain R2 before certifying attribution. If schema changes become necessary, review design and run M. Rollback disables unsafe commands and preserves staged objects.

## A05 · Terminate active sessions server-side

- **Depends on A04 and R1 before contract changes.** Pkg/auth/src/{login,tokens,registration}.ts, A/middleware/auth.ts, A/routes/{auth,ws-ticket}.ts, C/{ticket-verifier,server,access-dispatch,live-edit}.ts and W/contexts/AuthContext.tsx. Carry approved authoritative session validity across HTTP, refresh, ticket issuance/consumption, live dispatch and edit proofs. Keep existing workspace checks.
- **Regression and acceptance.** Extend T/auth-flow.test.ts, T/ws-fail-closed.test.ts and T/live-revocation.test.ts. Exercise two devices, refresh rotation/reuse, logout-current versus all, offboarding, token expiry, pre-issued ticket, active connection, lost hint and DB outage. Require zero protected admissions after committed termination, unaffected sessions preserved when appropriate and idle closure within proposed 7 s with healthy DB. No JWT query parameter. Reauthenticate incompatible legacy sessions.
- **G S F W plus M for approved session schema.** Rollback blocks admissions and forces fresh authentication. Never reactivate revoked credentials.

## A06 · Bind offline reads to committed bytes

- **Depends on A03–A05.** W/lib/{collab-provider,read-cache}.ts, W/hooks/useCollaboration.ts and C/{server,room-manager,snapshot-service}.ts. Separate live sync from durable proof. Cache only bytes demonstrably matching a committed generation for this account, workspace and document. Fall back to the last proven copy or no offline view.
- **Regression and acceptance.** W/__tests__/{offline-read,collaboration}.test.ts and T/fixtures/offline-{browser.ts,client.tsx}. Block PUT, admit a late viewer, interleave a remote edit with an older acknowledgement, then disconnect. Compare offline content with the committed object. Test reordered proof, restore, timer suspension, account switch, blocked deletion and logout. Enforce earlier of 15 minutes or credential expiry, cold lock and zero offline replay.
- **G S F W.** No SQL or new snapshot format. Disable offline display if proof becomes incompatible.

## A07 · Bound continuous-edit recovery

- **Depends on A06.** C/room-manager.ts update timer, queueRoomPersistence, finalizeRoom and drainRooms, C/snapshot-service.ts and C/index.ts. Keep quiet debounce and introduce a maximum dirty-age trigger without overlapping saves or creating numbered interval history.
- **Regression and acceptance.** C/__tests__/collab-persistence-failures.test.ts and T/cross-instance-fencing.test.ts. Reproduce at an edit rate faster than debounce for 60 s. Proposed healthy local bound is a capture at least every 5 s while dirty and no admitted revision waiting over 10 s for durable confirmation. Test delayed PUT, failed lease, last disconnect, rejoin, blocked drain and crash after acknowledgement. Confirm only captured revisions, retain unsaved work and report degraded state on failure.
- **G F W.** No SQL. Drain before reverting scheduler changes. Keep the last committed pointer and do not force-kill isolated work.

## A08 · Order single-process restore and retries

- **Depends on A04–A07 and R3 before behavior changes.** C/{room-manager,server,snapshot-service}.ts, A/routes/documents.ts and W/lib/api.ts. Establish the chosen boundary for racing edits. Bind a UUID to each checkpoint/restore intent and reuse it through ambiguous retries. Preserve W5 semantics.
- **Regression and acceptance.** C/collab-restore.test.ts and T/{document-versions,cross-instance-fencing,distributed-room}.test.ts. Race insert, deletion, format and title edits with prepare/commit, lose the response, retry after restart and after a later checkpoint. Require admitted work accounted for, one version, event and epoch advance per restore, correct selected content, no stale replay and explicit warning for unconfirmed edits.
- **G S F W.** Reuse 0016 and 0020 with no expected SQL. On ambiguity pause restores and preserve objects, history and compatible writers.

## A09 · Establish producer and delivery lifecycle

- **Depends on A02, A08.** Pkg/jobs/src/{boss,invitation-email,idempotency}.ts, A/lib/invitation-service.ts, C/snapshot-service.ts, apps/workers/src/main.ts and handlers/{send-invitation-email,reconcile-invitations}.ts. Verify producer startup and termination in each process. Handle unavailable queue, null send result, retries and ambiguous provider acceptance. Verify SMTP boolean parsing in Pkg/config/src/env.ts.
- **Regression and acceptance.** Extend T/workspace-invitations.test.ts and worker delivery tests. Start fresh producers with consumers and reconciliation stopped. Verify a real job row before enabling either. Simulate duplicate claims, restart, stale token, key rotation and a lost delivery receipt using a controlled local transport. Require observable reconciliation, no false sent status, no raw token and no duplicate logical invitation. Do not claim exactly-once transport. Queue failure cannot invalidate a committed snapshot. Preserve AGENTS.md §3 identities and leave AI handlers dormant.
- **G S F.** Use existing delivery claims first. Review any new durable state before M. Pause issuance, retain jobs, claims and old decryption keys on rollback.

## A10 · Separate core and optional health

- **Depends on A09.** A/routes/health.ts, C/{health,server}.ts, Pkg/{storage,redis,database,ai-gateway,vector-store}/src/health.ts, scripts/health-check.sh and scripts/scripts.test.ts. Separate process liveness, bounded core readiness and restricted optional diagnostics. Check bucket capability, writer pressure, drain and worker initialization explicitly.
- **Regression and acceptance.** Test real core-only startup with optional endpoints absent and timed-out dependencies. Core ready without AI, correct HTTP 503 for required service failure or unsafe admission, healthy liveness while recovering, no private errors exposed. Health script must use correct ports, deadlines and nonzero failure exit. Preserve separate optional image probe qualification for later.
- **G F.** No SQL. Roll back probe routing with the matching application version. Never advertise unsafe readiness.

## A11 · Reproduce CI, production build and application images

- **Depends on A01, A09–A10.** .github/workflows/ci.yml, package.json, turbo.json, app package scripts, apps/web/next.config.js, .env.example, scripts/dev-setup.sh and planned local container build definitions. Package Next.js, Express, collaboration and workers separately. Scope secrets by service and pin production inputs. Check proxy CORS, explicit trusted hops, atomic rate limits, request size and WS resource limits locally in A/{app,middleware/rate-limiter}.ts and C/server.ts.
- **Regression and acceptance.** Clean Linux checkout and CI exercise migrations, explicit mandatory DB mode, shell execution, build, lint and local browser tests. Missing DB, wrong production key, missing artifacts or failing core probes fail the job. Start all four images locally with synthetic secrets, controlled mail and no optional services. Verify /api/v1 and WS paths, private listener exclusion, single-writer default, origin and quota behavior, oversized input rejection and signal drain. Confirm no embedded secrets, no dependence on host dist or node_modules. Record package and image inventories and scan results or unresolved scan blockers.
- **G S F P W.** No SQL. Withdraw failing local image set as a unit. No registry push, production network or certificate required.

## A12 · Correct user workflows

- **Depends on A05–A11.** W/app, W/contexts, W/components/editor/{DocumentEditor,EditorStatusBar}.tsx, W/components/documents/{DocumentHeader,VersionHistoryPanel,DocumentPermissionsModal}.tsx and W/lib/api.ts. Reconcile title/body state, distinguish flush from checkpoint, unify preview/list restore confirmation and prevent concurrent submissions. Correct permission, invitation, disconnected and ambiguous failure feedback.
- **Regression and acceptance.** Extend W/__tests__/{document-lifecycle,document-persistence,document-permissions}.test.ts and browser fixtures. Walk all roadmap §9 rows locally with synthetic accounts, simulated mail and actual UI. Require accurate saved/interrupted indicators, accessible retry, correct hierarchy and ACL denial, no account leakage and a single confirmed restore across response loss. Keep deployed SMTP and real-user UAT for 3B.
- **G S F W P.** No SQL. Roll back matched browser and API contracts, hiding incompatible controls.

## A13 · Local backup and restore rehearsal

- **Depends on A02–A12.** Pkg/database/src/migrate.ts, Pkg/storage/src/{client,snapshots}.ts, C/snapshot-service.ts and planned scripts under scripts/. Build a local manifest, quiesced SQL export, paired object copy, read-only reachability inventory and isolated restore verifier. Include legacy references, versions, candidates, audit dependencies, claims and migration hashes.
- **Regression and acceptance.** Use a synthetic source and empty disposable destination, prevent external mail and fence original writers. Refuse nonempty targets. Detect missing/corrupt bytes and mismatched ledger in disposable copies. Reopen every declared reference, compare hashes, decoded formatting and permissions, check sequence continuity, clean Redis, restart, save and restore. Record elapsed time and last matched generation. Leave original stores untouched. No automatic deletion, off-host target, production WAL or RPO certification.
- **G S F plus isolated restore transcript.** No new SQL. Abandon failed destination, retain source and evidence, correct tooling and retry against a fresh empty target.

## A14 · Minimal instrumentation

- **Depends on A07–A13.** Pkg/config/src/logger.ts, A/middleware/error-handler.ts, C/{room-manager,cluster,access-dispatch,snapshot-service}.ts, Pkg/database/src/client.ts and worker lifecycle. Emit bounded counters, durations and structured events for roadmap §8 signals. Add local capture of propagation and persistence delay without user payloads. No monitoring deployment.
- **Regression and acceptance.** Drive local save/retry, denied frame, queue failure, slow pool, reconnect and blocked shutdown. Verify signal changes and recovery, bounded labels, restricted diagnostics and zero canary secrets, ticket URLs, document text or invitation tokens across output. Include application image logs and numeric units.
- **G S F.** No SQL. Disable faulty instrumentation and retain essential redacted failure reporting.

## A15 · Local performance, security and exit review

- **Depends on all earlier rows.** T/{live-revocation,distributed-room,cross-instance-fencing}.test.ts, tests/security/, browser fixtures and A14 instrumentation. Run isolated local baselines and record machine, contention, clock method and limits.
- **Regression and acceptance.** Three bounded local runs of 101 editor sockets and an observer with at least 100 matched updates per run. Preserve the existing <150 ms p95 assertion per run. Add deletion, formatting, presence and multi-workspace controls, distinguish seeded sockets from real ticket traffic and exercise real admission separately. Count dropped samples as failures. Compare SQL, object and decoded post-restart state. Require no unauthorized frames, no lost acknowledged updates, no unexplained errors and all targeted outage/revocation regressions passing. Investigate outliers without suppressing failed runs. No extended soak or SLA claim.
- **G S F W P and A13 evidence.** No SQL. Compare historical 995/29/24 results with actual additions and changed scope. Record final artifacts, counts, timings, unresolved operational risks and exact restart point in PHASE_3_PROGRESS.md. On failure withhold engineering acceptance and return to the owning row. No automatic launch, 3B execution or AI implementation.
