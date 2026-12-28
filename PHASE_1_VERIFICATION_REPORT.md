# Phase 1 verification report

**12 December 2026 · `main` · `c6cbf301f97e6a42c1b31563fdd0d0204f395825`**

**The development verification baseline is green.** All 887 tests passed, including all 12 files that failed in the initial audit. Both dedicated security runs passed 27/27, including the run that requires database setup. The forced monorepo typecheck passed all 24 tasks with zero Turbo cache hits.

Two infrastructure diagnostics remain open. Docker reports Qdrant and LiteLLM as unhealthy because the configured health-check executable is absent from their images. Both services responded to direct HTTP checks. No application failure was confirmed by this rerun.

## Infrastructure recovery

Docker Desktop’s `desktop-linux` engine answered with client and server version **29.7.2**. Compose was **5.4.0**. All five `knowledge-*` containers already existed and initially showed `Exited (255)`. `docker compose start postgres redis minio qdrant litellm` restarted those same containers. The other project’s stopped PostgreSQL container was left alone.

| Service | Existing host mapping | Verification from host or container |
|---|---|---|
| PostgreSQL 16.15 | 5433 → 5432 | Docker healthy. `pg_isready` accepted connections. Authenticated host connections verified the database, version and effective roles on both configured databases. |
| Redis 7.4.11 | 6379 → 6379 | Docker healthy. Both the host client using the test URL and `redis-cli -n 1 ping` returned `PONG`. Tests used logical DB 1. |
| MinIO RELEASE.2025-09-07T16-13-09Z | 9000 API, 9001 console | Docker healthy. The host live probe returned HTTP 200. Signed S3 `HeadBucket` requests for both `snapshots` and `versions` returned 200 before testing. |
| Qdrant 1.19.1 | 6333 → 6333 | Docker unhealthy. Host `GET /healthz` and the version endpoint returned 200. The container probe logged `/bin/sh: 1: curl: not found`. |
| LiteLLM | 4000 → 4000 | Docker unhealthy. Host `GET /health/liveliness`, `/health/readiness` and `/v1/models` returned 200. The model list contained the configured embedding, generation, suggestion and tags aliases. The container probe logged `/bin/sh: line 0: curl: not found`. Upstream model inference was outside this verification. |

The Compose network is `knowledgeplatform_default`. Existing project data volumes are `knowledgeplatform_pgdata`, `knowledgeplatform_miniodata` and `knowledgeplatform_qdrantdata`. Redis retains its existing volume at `/data`. LiteLLM uses the existing configuration bind mount at `/app/config.yaml`. The engine also listed anonymous volumes and another project's resources. Recovery required no container recreation, volume removal, port change, database reset, dependency installation, or environment-file edit. See [docker-compose.yml](docker-compose.yml) and [the LiteLLM model aliases](config/litellm_config.yaml).

## Database identity and migration history

| Context | Host endpoint | Effective runtime / migration role | Ledger before | Ledger after migration check |
|---|---|---|---|---|
| Development (`.env`) | `localhost:5433/knowledge` | `knowledge_app` / `app` | Exact match, 15/15 | Already current, inspected read-only |
| Tests (`.env.test`) | `localhost:5433/knowledge_test` | `knowledge_app` / `app` | 14/15, only 0015 absent | **15/15**, exact ordered filenames, no extras |

Live SQL confirmed `current_user = session_user` for both roles. Runtime `knowledge_app` has neither superuser nor BYPASSRLS. Migration role `app` has both. The PostgreSQL server listens internally on 5432. The example env file uses host 5432, while the Compose mapping, actual environment files and CI use host **5433**.

I ran `pnpm db:migrate` once with both connection URLs explicitly selected from `.env.test`. It exited 0 and printed `SQL Migrations completed successfully.` The ledger check before and after identifies [0015_workspace_member_user_visibility.sql](packages/database/migrations/0015_workspace_member_user_visibility.sql) as the sole addition. A fresh connection using the runtime role confirmed the complete 15-file ledger on `knowledge_test`. The repository's integrated test hooks can also call its ledger-aware migration runner. [Migration runner](packages/database/src/migrate.ts)

The test commands inherited process-scoped PostgreSQL, Redis, MinIO, Qdrant and LiteLLM settings from `.env.test`. `NODE_ENV=test` and `EMAIL_PROVIDER=mock` were explicit. This matters because the application config reads `.env` first and only falls back to `.env.test` if the database URL is unset. The tests use their normal fixtures and may leave fixture rows or objects on the designated test infrastructure. [Environment loader](packages/config/src/env.ts) · [Vitest configuration](vitest.config.ts)

## Typechecking

| Command | Result |
|---|---|
| `pnpm typecheck` | Exit 0. 24/24 Turbo tasks successful across 14 workspaces, 24 cache hits, 0.546 s. |
| `pnpm typecheck --force` | Exit 0. 24/24 successful, **0 cached**, 13.64 s. This includes upstream builds required by the existing Turbo graph. |
| `pnpm --filter web exec tsc --noEmit --incremental false` | Exit 0. Additional direct check because the web workspace enables TypeScript’s separate incremental cache. |

## Test execution

Each command ran separately. The security suite is included in the full suite, so the rows below represent repeated checks of the same 27 cases.

| Command | Exit | Files passed / collected | Tests collected | Passed | Failed | Skipped | Setup failures | Test or hook timeouts | Duration |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `pnpm test` | 0 | 95/95 | 887 | **887** | 0 | 0 | 0 | 0 | 139.57 s |
| `pnpm test:security` | 0 | 12/12 | 27 | **27** | 0 | 0 | 0 | 0 | 14.14 s |
| `$env:REQUIRE_DB = '1'` then `pnpm test:security` | 0 | 12/12 | 27 | **27** | 0 | 0 | 0 | 0 | 13.81 s |

**Confirmed application-level failures: zero in these executions.** There are no failing test names, setup exceptions, or timeout messages to list. The two actual infrastructure errors are recorded verbatim in the service table. Some tests deliberately induce failure paths and log errors while passing. The counts above follow Vitest’s case and suite outcomes.

**Security evidence.** The original default security run also reported 27 passes, but its DB-required rerun stopped seven suites in setup and completed only five tests. Here mandatory setup succeeded for all seven DB-dependent suites. This adds evidence for the runtime role, cross-workspace isolation, RLS, ticket issuance, audit visibility and local authentication checks. Four existing invariant files still use fixtures for vector filtering, suggestion review, audit completeness and retrieval revocation. The scope of their assertions is unchanged. Likewise, a reported pass in the full suite cannot expose a silent early return inside an individual integration test. [Real-role checks](tests/security/real-role-rls.test.ts) · [Workspace isolation](tests/security/invariant-2-workspace-isolation.test.ts) · [Ticket access](tests/security/invariant-3-websocket-auth.test.ts) · [Fixture example](tests/security/invariant-1-qdrant-filter.test.ts) · [Integration guard example](tests/integration/document-versions.test.ts)

## Comparison with the original audit

At the same source commit, the full suite went from **679 passed, 60 failed and 148 blocked at setup** to **887 passed**. All 12 previously failing files passed on the first full rerun. The original failures disappeared after infrastructure recovery and the pending test migration. This run does not isolate the contribution of each environment change.

| Test file | Original run | This full run |
|---|---|---:|
| [collab-restore.test.ts](apps/collab-server/src/collab-restore.test.ts) | 14 of 22 failed | 22/22 passed |
| [collab-server.test.ts](apps/collab-server/src/collab-server.test.ts) | 14 of 15 failed | 15/15 passed |
| [collab-write-enforcement.test.ts](apps/collab-server/src/collab-write-enforcement.test.ts) | 2 of 2 failed | 2/2 passed |
| [snapshot-service.test.ts](apps/collab-server/src/snapshot-service.test.ts) | 1 of 8 failed | 8/8 passed |
| [redis.test.ts](packages/redis/src/redis.test.ts) | 13 of 18 failed | 18/18 passed |
| [t4-remediation-round2.test.ts](tests/integration/t4-remediation-round2.test.ts) | 16 of 18 failed | 18/18 passed |
| [cross-instance-fencing.test.ts](tests/integration/cross-instance-fencing.test.ts) | Setup blocked 15 | 15/15 passed |
| [email-verification.test.ts](tests/integration/email-verification.test.ts) | Setup blocked 41 | 41/41 passed |
| [failure-path-scenarios.test.ts](tests/integration/failure-path-scenarios.test.ts) | Setup blocked 10 | 10/10 passed |
| [invitation-api.test.ts](tests/integration/invitation-api.test.ts) | Setup blocked 35 | 35/35 passed |
| [phase5-e2e.test.ts](tests/integration/phase5-e2e.test.ts) | Setup blocked 19 | 19/19 passed |
| [workspace-invitations.test.ts](tests/integration/workspace-invitations.test.ts) | Setup blocked 28 | 28/28 passed |

**What the collaboration results cover.** The distributed fencing suite calls `getOrCreateRoom`, `restoreDocument`, `flushRoomPersistence`, `loadRoomSnapshot` and `persistRecoverySnapshot` with PostgreSQL, Redis and MinIO available. The T4 remediation suite also covers lock sequencing and failure handling, with database and storage test doubles for some cases. The separate write-enforcement tests cover editor/viewer frames. These results support the tested paths. The audit's findings on cold-room recovery, last-disconnect persistence failures and revocation of an already-open socket still require scenario-specific evidence. [Room manager](apps/collab-server/src/room-manager.ts) · [Snapshot service](apps/collab-server/src/snapshot-service.ts) · [Initial audit](docs/INITIAL_CODEBASE_AUDIT.md)

## CI comparison and remaining infrastructure work

| Area | Checked-in CI | Local verification |
|---|---|---|
| Runtime | Ubuntu, Node 22, pnpm 9.0.0, frozen install | Windows PowerShell, Node 22.18.0, pnpm 9.0.0, installed dependencies, Vitest 1.6.1. |
| Infrastructure | Starts PostgreSQL, Redis and MinIO with `--wait` before tests. Starts the wider stack afterward. | Reused all five existing containers. Used authenticated DB/bucket checks and direct HTTP probes to distinguish service reachability from a failed Docker health command. |
| Isolation | CI explicitly selects `knowledge` on port 5433 and default Redis DB 0 on its runner, migrates and checks the runtime role. | Used the pre-existing `knowledge_test` and Redis DB 1. Inspected the shared development DB read-only. Verified both role identities and matched migration filenames. |
| Gates | `CI=true`, `pnpm typecheck`, `pnpm test`, `pnpm test:security`, then the setup and health scripts. | Ran each requested command individually, repeated security with `REQUIRE_DB=1`, and forced a fresh typecheck. This establishes a local result for the commit. A hosted CI run was outside scope. |

The two failing Compose checks are `services.qdrant.healthcheck` (`curl -f http://localhost:6333/healthz`) and `services.litellm.healthcheck` (`curl -f http://localhost:4000/health`). Their shell errors are in the infrastructure table. The existing health script also probes port 3000 for the API, while the API server defaults to 3002, and its `curl -s … || echo` checks cannot enforce readiness. The setup script starts the full stack and migrates the environment-selected database. For this run, targeted checks and an explicitly scoped migration preserved the intended separation of local development and tests. [CI workflow](.github/workflows/ci.yml) · [Health script](scripts/health-check.sh) · [Setup script](scripts/dev-setup.sh) · [API port selection](apps/api-server/src/server.ts)

## Recommended next steps for review

1. Accept this commit and the `knowledge_test` configuration as the pre-Phase-2 baseline. Retain the mandatory-DB security run when comparing future results.
2. Track the two broken Docker probes as infrastructure maintenance. Verify any later change against both Compose status and service endpoints. Align the smoke script with the deployed API port and HTTP failure handling.
3. In Phase 2, prioritize evidence for recovering the last acknowledged edit after restart, retaining dirty room state when final persistence fails, and revoking read/write on already-open sockets. Keep these audit findings separate from the resolved environment-dependent test failures.

This verification introduced no application, test, migration-source, dependency, or architecture changes. The only durable schema work requested by the baseline was applying the existing migration 0015 to the designated test database.
