# Phase 3A engineering verification

29 December 2026 · Windows workstation and local Linux containers

**A01–A15 passed their local gates. Real-user release remains blocked.** The owner can review the uncommitted candidate and decide the next development phase independently of production provisioning. No push, deployment, external email, AI or RAG work. Distributed deployment remains disabled.

See the [execution plan](PHASE_3A_EXECUTION_PLAN.md), [evidence log](PHASE_3_PROGRESS.md), [decision record](PHASE_3_DECISIONS_REQUIRED.md), [handoff](PHASE_3_HANDOFF.md) and [open operational checklist](PHASE_3B_RELEASE_CHECKLIST.md).

## What changed

| Work | Implementation and checks |
|---|---|
| A01–A03 | scripts/release-manifest.cjs checks Git archive contents. Migrations 0021 and 0022 restrict ledger privileges and guard restore epochs. tests/security/real-role-rls.test.ts and tests/integration/document-authority.test.ts check enforcement. |
| A04–A05 | apps/collab-server/src/version-authority.ts and snapshot-service.ts recheck the actor under publication locks. Audit attribution follows the authenticated publisher or known writer. Migration 0023, packages/database/src/session.ts and packages/auth/src/tokens.ts bind authentication to a rolling PostgreSQL family record. Logout and operator disable apply across HTTP, pending tickets and live dispatch. Earlier incompatible sessions require login. |
| A06–A08 | apps/web/src/lib/collab-provider.ts and read-cache.ts require matching committed bytes for offline display. apps/collab-server/src/room-manager.ts bounds recovery during continuous editing, saves admitted edits before restore and retires old peers. UUID retry and audit-based replay protect history. Automatic recovery is separate from numbered checkpoints. |
| A09–A10 | packages/jobs/src/boss.ts, scripts/bootstrap-jobs.cjs and apps/workers/src/handlers handle producer initialization, reconciliation, claim checks and ambiguous delivery. Known uncertainty is held for manual review under SMTP_OUTCOME_UNKNOWN. Expired crash claims allow takeover and potential duplicate physical mail. Core readiness and liveness are independent of optional AI services. Bucket HEAD verifies visibility. |
| A11–A12 | .github/workflows/ci.yml, Dockerfile and scripts/build-images.sh package four applications. Approved TypeScript ESLint tools pinned to 8.46.4. Browser workflows cover verification remount, title retry, save and checkpoint state, ACL feedback, invitation status and retry after a lost restore response. |
| A13–A15 | scripts/recovery-drill.cjs exercises paired recovery. packages/config/src/metrics.ts and service entrypoints emit bounded internal summaries. tests/integration/live-revocation.test.ts measures matched updates with real authorization and checks cold recovery. |

## Final verification

Node 22.18.0, pnpm 9.0.0, Windows 10.0.26300, Intel i7-12700H, 20 logical processors, 16011 MiB RAM. Use the PowerShell process settings in [Phase 2 handoff](PHASE_2_HANDOFF.md) and verify the endpoints before DB tests. PostgreSQL 16 on localhost port 5433 served knowledge_test as knowledge_app and migration identity app. The ledger matched all 23 filenames. Redis 7 DB 1 returned PONG. MinIO snapshots and versions each returned 200. Only the three core containers remained running, all healthy. Tests used synthetic accounts and mock mail.

| Command or check | Result | Duration |
|---|---|---|
| pnpm lint --force | 4/4 tasks | 4.168 s |
| pnpm typecheck --force | 24/24 uncached | 15.005 s |
| pnpm test:security with REQUIRE_DB=1 | 36/36 in 13 files | 17.54 s |
| pnpm test with REQUIRE_DB=1 | 1076/1076 in 104 files | 441.88 s |
| pnpm build --force with NODE_ENV=production | 14/14 uncached | 49.701 s |
| node scripts/browser-ui.cjs | Compiled Next onboarding, editing, history, ACL, reload, invitation, logout and sign-in passed | Local Chrome |
| tests/integration/fixtures/offline-browser.ts via vite-node | Two tabs, committed offline display, expiry, access change, account switch, response-loss restore and reconnect passed | Local Chrome |
| bash scripts/build-images.sh and node scripts/smoke-images.cjs | Four non-root images, clean migrations, schedule, API rewrite, ticketed upgrade, private listener exclusion, signal logs, canaries and shutdown passed | Local Docker |
| node scripts/recovery-drill.cjs | Paired cut, isolated import, rejection controls, replay, save and restore passed again on final images | 19.007 s timed drill |
| git diff --check | Exit 0 | Tracked changes |

No failed, skipped, timed-out or setup-failed tests in either final suite. Security cases are included in the full run. The Phase 2 reference was 995 tests across 99 files, 29 security tests and 24 typecheck tasks. Net increases are 81 total and 7 security tests. The full run includes 33 cross-instance fencing, 23 live revocation and 7 distributed-room cases. These tests do not authorize distributed deployment.

The two-tab fixture emitted four index enqueue warnings with the in-process producer offline. Independent producer and outage tests in tests/integration/cross-instance-fencing.test.ts verified the real job row and durability on queue rejection. Next still advises that its optional lint plugin was not detected. Hosted CI was not run. Exceptional UI paths also use component and integration tests. The browser evidence covers local Chrome and simulated mail only.

## Performance and durability

Run `pnpm exec vitest run tests/integration/live-revocation.test.ts -t '101 live editors'` serially. Each invocation selected one test and intentionally filtered 22. Use performance.now on one host from send to observer callback, 5 ms pacing, and nearest-rank percentiles. A single editor account uses 101 independently upgraded sockets with seeded Redis tickets. HTTP ticket issuance, a separate owner observer, a second workspace and denied mismatched admission are checked separately. This does not simulate 101 distinct authenticated users or WAN latency.

| Run | Free MiB | p50 ms | p95 ms | p99 ms | Peak loop ms | Dirty to ack ms |
|---|---|---|---|---|---|---|
| 1 | 2185 | 18.22 | 28.80 | 29.95 | 16.32 | 1026.79 |
| 2 | 2207 | 17.18 | 27.74 | 28.97 | 26.82 | 976.01 |
| 3 | 2135 | 7.78 | 10.51 | 12.56 | 14.22 | 812.91 |
| Full suite | 1174 | 34.14 | 57.37 | 60.65 | 17.10 | 1109.14 |

All four runs matched every timed insert, below the unchanged 150 ms p95 gate. Separate delete-only and formatting frames reached sequence 103. Presence arrived and the other workspace received zero frames. The acknowledged SQL text, decoded recovery object and independently hydrated child matched. The final generation was 2. The continuous-edit test recorded 295 edits, 15 PUTs, a 4172.40 ms maximum gap and 4243.01 ms maximum age over 60 seconds.

**Adverse evidence remains relevant.** A08 recorded 205.79 ms and a separate shared-IP 429. A11 recorded 152.59 ms and a 7087.10 ms recovery gap during concurrent image work at 234 MiB free. Eight tests failed on that loaded run. See the [chronology](PHASE_3_PROGRESS.md) for test names, timeouts and repeats. Isolated reruns passed without threshold changes. Memory and build contention are plausible contributors. No single cause was established. Preserve capacity headroom and repeat under representative conditions before real use.

### Recovery transcript

The final run used a new internal network, no host ports, one-shot writers, no consumers, tmpfs stores, a fresh database on the same disposable PostgreSQL cluster and independent empty Redis and MinIO targets. The manifest and dump are transient. The drill is scoped to a known synthetic dataset and existing cluster roles.

```text
23 migrations applied
cut 2026-12-29 11:52:33.033342 UTC   LSN 0/1AB7E38
manifest SHA256 af06a661061f4dd05a55a35c8107e2bad6a83212941b67183507b9d3c54b4078
matched generation 3   objects 8   references 5
missing legacy object, corrupt current bytes and ledger mismatch refused
nonempty SQL and object destinations refused   Redis empty
ACL, audit, claims, metadata, hashes and decoded formatting matched
source unchanged   replay, save, restore and restart passed
final generation 5   elapsed 19007 ms excluding fixture setup
```

Every object remains protected, including candidates and unknown uploads. No SQL reset or deletion of existing objects or volumes. No production backup, WAL continuity, off-host copy or joint RPO/RTO demonstrated.

## Candidate identity

HEAD remains `a3a7a0734a5756a4c5897b612fbf45da12b9da7a`. The A01 archive contains 384 paths and represents the previous commit. The tested working tree has 410 fingerprinted paths. Its SHA-256 is `268b1f3e4a8d1550c06a8f404694af20a9c7c2a1dde2187793b05ddd6f68a934`. Compute it with Node by sorting the nonempty NUL-separated paths from `git ls-files -z --cached --others --exclude-standard`, excluding this report, PHASE_3_PROGRESS.md, PHASE_3_HANDOFF.md and PHASE_3_DECISIONS_REQUIRED.md. Hash raw bytes per path, then hash UTF-8 JSON.stringify of the ordered array of [path, lowercase SHA-256] pairs. Line endings matter. This identifies local bytes without signing a release or attesting historical database contents.

| File | SHA-256 |
|---|---|
| pnpm-lock.yaml | 697dc85bd70f0b6e3f519fa16e6d3688aad8c599b5cbf9602159eae67db0f555 |
| Dockerfile | b7f27c61bb3a8eb5eeae36a59b8c2b18b09ba2c554d4aa4d1e40a01464b0146a |
| 0021_migration_ledger_privileges.sql | 0434b64441d010578de238354689378969977cf828e5c2a3d90849c965e3df49 |
| 0022_guard_restore_epoch.sql | 5d66ba385ccc8243e71cf20190fbff6591adc29c1dfd9023243902a8ff6d6b11 |
| 0023_auth_sessions.sql | 50e6b95e2be2ba12758c0d3d881ae34b2a7b645f6e632b0c98d7f0b42e03345d |

The final local images were built at A14. A15 changed only an integration test outside the image context and evidence documents. Docker inspection confirmed the same IDs after the final browser tests.

| Local skp-local image tagged a11 | Docker image ID, SHA-256 | Bytes |
|---|---|---|
| api-server | 5f4841680464efe34cd262b7da0392f084298a0f508693f9432856c8f2431cf6 | 215124854 |
| collab-server | 0bf9df9c1c174c1fde438568dc32f7e0aa98dca278f26ee1dda4331bacc9e718 | 215116405 |
| workers | e405209744edc48f847a04e83f1b4f5886ea71d500033da97803f3ff1f66d4aa | 215092067 |
| web | 1f0dfbe7b9436b02de321099ca4bd9eb93196027cbfac2958b0964740c2ec265 | 216541729 |

## Release boundary

- Review tracked and untracked files as one candidate. Generate a clean archive and repeat gates against the eventual immutable revision. CI configuration is local. Dependency and image vulnerability assessment remains open because no local Grype or Trivy was available and no private inventory was sent to a remote scanner.
- Keep the matched application set, additive SQL, migration-only pg-boss bootstrap and session cutoff together. If verification regresses, pause affected admissions or restores, preserve records and objects, and repair forward. Never restore broad grants or reactivate revoked sessions.
- Complete every [Phase 3B item](PHASE_3B_RELEASE_CHECKLIST.md) before real-user release, including private TLS command routing, production identity separation, real SMTP, backups and recovery objectives, monitoring and staffing, soak and availability rehearsal, deployed browser acceptance and sign-off. Multi-host activation requires separate qualification.
- Additional product work requires separate direction. No automatic release action follows this checkpoint.
