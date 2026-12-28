# Phase 3 · Internal alpha release and implementation plan

14 December 2026 · Planning only · Review base `c6cbf301f97e6a42c1b31563fdd0d0204f395825` plus the local working tree

## 1. Executive summary

**Hold the first real-user release.** There is enough local evidence to plan a rehearsal with synthetic data. There is no verified deployable revision, production-like environment, recovery drill or operational sign-off. A clean checkout of HEAD would omit essential security code and all five Phase 2 migrations.

The smallest target consistent with [architecture §16](docs/ARCHITECTURE.md) is one internal VM (8 CPU, 32 GB RAM), Docker Compose, one collaboration process, approximately ten named users and 100 documents. Use the four application services and PostgreSQL, Redis and MinIO. Keep distributed mode disabled and AI services outside the alpha critical path. This accepts a host failure domain and requires a tested restore. See [decisions D1–D9](PHASE_3_DECISIONS_REQUIRED.md).

**Release blockers, in order of consequence**

1. Protect the release artifact, database authority and secrets. Close the migration-ledger and restore-epoch privilege gaps. Verify the actual TLS, proxy, ticket and logout boundaries.
2. Prove that “saved”, offline copies and restored state all refer to durable content. Exercise failed writes and shutdown without a supervisor silently killing the last copy.
3. Demonstrate the complete non-AI stack, including real queue production, invitation delivery and useful health signals. Restore the matched SQL and object set on an empty host.
4. Meet the defined load, recovery, browser, alert and support gates before inviting users. The distributed gate becomes mandatory if more than one collaboration process can serve traffic, including during rollout.

**Evidence convention.** Observed means file inspection or a read-only local check on the date above. Historical means reported in a prior phase. Risk means a consequence to validate. All future actions, thresholds beyond the PRD, timings and staffing below are proposals. No source, configuration, SQL, runtime state or deployment was changed for this review. No fresh build, suite, login, load test or failure injection was run.

The [PRD](PRD.md) alpha milestone prioritizes FR-1–4 and FR-12–13. Follow the [approved decisions](PHASE_2_DECISIONS.md) where FR-4 conflicts with offline scope. Reconcile server-admitted work only. Keep disconnected views read-only, cold launch locked, the existing permission matrix and W5 Option A. Do not add search ingestion, embeddings, vector indexing, question answering, RAG, AI generation, connectors or billing. Comments and other unfinished product features are outside this release plan.

## 2. Phase 2 release-readiness review

### Evidence and change control

- Read [AGENTS.md](AGENTS.md), the PRD, [architecture](docs/ARCHITECTURE.md), [initial audit](docs/INITIAL_CODEBASE_AUDIT.md), [Phase 1 baseline](PHASE_1_VERIFICATION_REPORT.md), Phase 2 [plan](PHASE_2_IMPLEMENTATION_PLAN.md), [progress](PHASE_2_PROGRESS.md), [decisions](PHASE_2_DECISIONS.md), [final report](PHASE_2_FINAL_REPORT.md) and [handoff](PHASE_2_HANDOFF.md). The early audit describes earlier code. Current source controls the implementation findings.
- Before these two reports, `git status --short -uall` showed **68 modified, 31 untracked, zero staged**. The tracked diff had 2,895 additions and 2,720 deletions. `git diff --check` passed for tracked changes. Appendix A accounts for the 99 paths. Git cannot establish authorship or exact phase provenance from an uncommitted tree. Review all entries and record an owner-approved revision, migration hashes, image digests and build inputs. Do not package the working directory wholesale. Ignored environment files and a local `dump.rdb` were present.
- Historical Phase 1 had 887 tests, 27 strict and 15 migrations. Historical Phase 2 had 995/995 in 99 files, 29/29 strict, 24/24 uncached tasks, 20 migrations, 7 two-process tests and a separate two-tab Chrome smoke. Focused counts overlap. The current test ledger independently has 20 entries ending in 0020. No parity with staging is established.

### What survives review and where evidence ends

Paths below are repository-relative. C = `apps/collab-server/src`, A = `apps/api-server/src`, W = `apps/web/src`, P = `packages`, T = `tests/integration`.

| Area | Observed implementation | Consequence and required proof |
|---|---|---|
| W1 recovery | C/snapshot-service.ts `loadRoomSnapshot`, `publishSnapshot`, `priorOperation` and P/storage/src/snapshots.ts `resolveObject` use immutable attempt/hash keys, SQL generation and writer fence, distinct numbered history and an operation UUID. Declared missing or corrupt objects fail closed. | Object upload precedes SQL commit. An orphan is possible. A backup of just the latest SQL row or a mutable filename is insufficient. Restore replay consults audit metadata for the version number. Preserve that dependency through retention. Test legacy plaintext, numbered and mutable lineage, ambiguous commit, corruption and counter loss. |
| W2 finalization | C/room-manager.ts `captureUpdates`, `acknowledge`, `retry`, `finalizeRoom`, `evictRoom` and `drainRooms` retain dirty state, retry the same final operation and isolate a superseded writer. C/index.ts catches termination signals. | Drain waits while isolated rooms exist. A timeout or host kill can lose memory-only edits. No verified operator resolution for an isolated room. A long continuously edited session can also postpone the reset-on-edit debounce. Measure oldest unconfirmed revision, verify periodic durability under continuous typing and rehearse a blocked stop. |
| W4a boundary | P/config/src/env.ts `productionSecret`, `privateAddress`, `privateOrigin` and C/server.ts `createCollabServer` enforce distinct JWT/service secrets, a private listener, timing-safe key check and a 64 KiB request cap. A/server.ts validates before bind. | Private literal IPs only. Loopback is container-local. Compose DNS names and binding all interfaces do not satisfy these checks. HTTP is accepted and defaults for data stores remain. Network policy and TLS cannot be inferred from validation. |
| W6a authority | P/database/src/{client,scoped-db,document-access}.ts bind identity transaction-locally. A/middleware/{rls,require-document-access}.ts and A/lib/{document-permission-service,document-service,workspace-service}.ts use capabilities. C/live-edit.ts `applyLiveEdit` checks synchronized handle, actor, workspace, document and current revision. | Older PATCH clients without an edit handle fail. Preserve owner precedence, restrictions on admins, editor-creator ACL limits, archive/move separation and denial by default. Test forbidden hierarchy edges, concurrent moves, archived parents and content-free errors. Never treat the UI or JWT role list as the authority. |
| W4b internal commands | C/version-authority.ts `assertVersionActor` rechecks document rights in publication. A/lib/document-version-service.ts delegates with no redirect and A/routes/documents.ts accepts optional `Idempotency-Key`. | The publication actor check alone does not acquire the W3a shared revision lock. Test a membership/ACL commit between that check and publication, including replay and concurrent restore. Require an explicit ordering point with no stale success after revocation. The service key remains highly trusted. |
| W6b audit | P/database/src/audit.ts `emitAuditEvent` joins the supplied write. P/auth/src/{registration,login,tokens,verification}.ts include actor events. A/routes/ws-ticket.ts writes Redis then retries a stable audit identity and attempts cleanup on failure. | Redis and SQL cannot commit atomically. Exercise audit failure, lost reply and failed cleanup. Verify exactly one logical success, no token returned on failure and bounded expiry. Per-save events are not an attribution log of every collaborator's keystrokes. Confirm FR-13 granularity. |
| W3a live access | C/ticket-verifier.ts atomically consumes tickets. C/server.ts checks document, revision and rights before upgrade. C/access-dispatch.ts `AccessDispatch` batches behind PostgreSQL locks, rejects on timeout and sweeps idle groups every five seconds. P/redis/src/pubsub.ts sends hints. | A workspace revision change disconnects unaffected sessions too. Reconnect bursts can exhaust shared ticket limits. Database stalls should fail closed. A short ticket lifetime does not bound the lifetime of an established socket. Test sign-out, token expiry, role change, archive and revoke/regrant separately. |
| W3b cache | W/lib/read-cache.ts `authorizeRead`, `cacheConfirmed`, `readConfirmed` separate detached content from credentials. W/hooks/useCollaboration.ts and the provider create a fresh live view on reconnect. | **P0 mismatch.** W/lib/collab-provider.ts calls `onConfirmed(bytes)` on initial SyncStep2. C/server.ts answers from the live room, which can contain uncommitted edits. A later persistence frame can also cause caching of the current merged doc without proving every remote update belonged to that save. Reproduce with a blocked PUT, a late join and offline transition. Require a commit-bound copy or no cached view. |
| W5 distributed | C/cluster.ts `open`, `collect`, `reconcile`, `command`, `tick` and `drain` implement signed document traffic, owner lease, five-second vectors, all-peer barrier, epoch checks and isolated candidates. C/presence.ts expires entries. | Local map validation does not compare membership across hosts. Missing configured peers can stall saves and drain. A remote client can keep an owner alive. Full-state transfer, candidate scans, 500 ms room checks, 3 s validity window and 10 s owner lease need contention tests. A queued slow operation can delay checks. No multi-host or rolling-release proof. |
| Restore semantics | C/room-manager.ts `restoreDocument` applies a staged transaction into a live single-process room and keeps racing edits dirty. Distributed restore uses the historical doc and retires the old epoch. | Do not infer the distributed barrier or forced reconnect in single-process mode. Test both explicitly. Define a visible restore boundary, order admitted changes and reject stale changes. Gate restore if ordering cannot be demonstrated. Mixed-mode writers are prohibited. |

### Migration review

All paths below are under `packages/database/migrations/`. Rehearse clean installation and upgrade of a populated 0015 copy. Use forward corrections only after approval. No SQL is proposed for execution here.

| File | Compatibility and risk | Required evidence |
|---|---|---|
| 0016_committed_recovery.sql | Nullable generation keeps legacy rows. Unique document/operation identity does not deduplicate absent IDs. | Verify pointer integrity, replay, uniqueness and lock duration on a realistic history table. Never revert to a mutable writer. |
| 0017_effective_document_permissions.sql | Security-definer functions use a fixed search path. Policies and transition triggers narrow writes including hierarchy and version creation. | Check function owners, grants and real runtime-role tests for all roles, target users and cross-workspace IDs. Preserve least privilege on restore. |
| 0018_audit_privileges.sql | Parent SELECT/INSERT, child privileges revoked. Default table grants change for the executing creator, not every possible creator. | Exercise creation under the actual deployment role. Confirm explicit future grants, no direct child access and no update/delete/truncate. |
| 0019_workspace_access_revision.sql | Private sequence and rows, trigger-driven revisions and shared locks require coordinated ticket and socket cutover. | Verify every existing workspace has a revision, no-op behavior, sequence continuity and contention. Drain old sockets and discard tickets lacking current proof. |
| 0020_restore_epoch.sql | Nonnegative bigint starts at zero. The earlier 0017 insert predicate and `guard_document_change` protected tuple do not cover this new field. | Runtime column UPDATE privilege was observed. Ordinary user-scoped writes must not set or change epoch. Test negative and authorized system paths in isolation. No evidence of an exposed REST field or a successful unauthorized change. |

## 3. Current deployment architecture and target

**Observed.** Root `docker-compose.yml` defines five data/AI services only. No checked-in application container builds, deployed proxy, production secrets, backup jobs or complete release manifest were found. The §16 diagram is a target. The logical application entry points exist.

```mermaid
flowchart LR
  U[Approved internal browsers] -->|HTTPS and WSS 443| E[Internal nginx or Caddy]
  E -->|UI 3000| W[Next.js]
  E -->|API 3002| A[Express]
  E -->|WS upgrade 3001| C[Collaboration]
  A -->|Private commands 3003| C
  A --> DB[(PostgreSQL 5432)]
  C --> DB
  J[Workers] -->|pg-boss| DB
  A --> R[(Redis 6379)]
  C --> R
  C --> S[(MinIO 9000)]
  A --> S
  J --> M[Approved SMTP]
  A --> M
```

| Service | Proposed packaging, ingress and data contract |
|---|---|
| Web | Build with `next build`, run `next start` on 3000. W/lib/api.ts uses a relative API base by default. Route `/api/v1/` at the edge before Next rewrites. Check the actual `apps/web/next.config.js` destination. Set `NEXT_PUBLIC_COLLAB_URL` to the approved HTTPS/WSS origin at build time. The fallback points to the browser's localhost. Keep secrets out of public variables, image layers and Turbo artifacts. |
| API | Build TypeScript, run `node dist/index.js` in apps/api-server. Explicit `API_PORT=3002`. No package start script there. Only the API prefix through the edge. A/app.ts uses default CORS. Prefer one origin for refresh cookies and credentialed requests. |
| Collaboration | Build TypeScript, use apps/collab-server/dist/index.js. Proxy only `/ws/doc/{id}` to 3001 with upgrade headers, bounded frames and tested idle behavior. Protect ticket URLs from logs. Port 3003 is private command traffic only. Block public internal paths on every host. |
| Private addressing | Recommended separate Compose containers on a restricted network with stable private literal listener address, matching API origin and private TLS termination. `COLLAB_INTERNAL_HOST` is the bind address, `COLLAB_INTERNAL_URL` the caller destination. The Node listener speaks HTTP. Verify certificate trust and IP SAN at the private TLS endpoint. Alternative colocated network namespace and loopback reduces routing work but couples isolation and lifecycle. See D2. |
| Workers | apps/workers/dist/index.js, no public port. PostgreSQL-backed queue, scheduled invitation reconciliation and approved SMTP egress. Keep non-alpha handlers from reporting successful product delivery. |
| Storage | PostgreSQL 16 private 5432, Redis 7 private 6379, MinIO private 9000 with 9001 restricted to operators. No host-wide publishes. Encrypt persistent database, object and any Redis volumes per §14. Provision snapshots and versions and preserve key material separately. |
| Later services | Qdrant 6333 and LiteLLM 4000 are private and excluded. No routes to end users. No inference or indexing verification is required for alpha. |

**Sequence.** Validate immutable build, secret references, DNS, clocks, trust and disk capacity → start protected stores → prove role and bucket access → run one controlled migration job and verify ledger/checksums → initialize queues and workers → start collaboration (buckets, private listener, public listener), API and web → verify end-to-end readiness → open internal edge. On shutdown stop admissions and new writes, settle in-flight commands, drain sockets and saves while private coordination and stores remain available, settle workers and API pools, then stop stores last. If blocked, keep the process and storage alive, page the operator and suspend rollout. Never let a default stop timer define durability.

## 4. Infrastructure gaps

| Evidence | Release impact and proposal |
|---|---|
| Docker inspection showed PostgreSQL 16, Redis 7-alpine and MinIO healthy, host-wide mappings 5433→5432, 6379 and 9000–9001. Named pgdata and miniodata, Redis volume at /data. | Development state only. Compose uses development credentials. `.env.example` uses host port 5432, CI uses 5433. Containers need private destinations rather than localhost. P/config/src/env.ts loads root and working-directory dotenv and conditionally falls back to test outside production. Pin process settings explicitly. Restrict migration credentials to the migration job. |
| Both optional containers were **exited 255**. Local GETs on 6333/healthz and 4000/health/liveliness refused connections. Their Compose probes still use curl. Read-only inspection found no curl under /usr/bin, /usr/local/bin or /bin in either container. LiteLLM retained a curl-not-found health log. | The earlier probe defect remains. Exit cause and current running health are unknown. Phase 1 HTTP 200s are historical. Do not infer a crash cause from a probe failure. Before beta test pinned images with an available native or external probe, bounded retries, Qdrant health and separate LiteLLM liveness/readiness. Avoid model calls for liveness. |
| A/routes/health.ts requires all five dependencies. P/ai-gateway/src/health.ts uses /health and P/vector-store/src/health.ts lists collections. C/health.ts checks core stores. C/server.ts adds persistence counts but bases normal HTTP status on dependency health. | The API can return 503 on the intended core-only deployment. Split cheap process liveness from time-bounded readiness, classify optional components separately, gate admission on persistence safety and avoid restart loops. Keep diagnostics and raw errors private. |
| Local HEAD on both MinIO buckets returned 200. Versioning status was unset. P/storage/src/health.ts lists buckets. P/storage/src/init-buckets.ts tries create on any HEAD error. | A list is no proof of object access. Distinguish absent from forbidden and timeouts, provision ahead of time, test scoped read/write and digest with synthetic data. Separate provisioning and runtime permissions. |
| P/jobs/src/boss.ts constructs a process-local instance. Only apps/workers/src/main.ts calls `startPgBoss`. A/lib/invitation-service.ts and C/snapshot-service.ts use `getPgBoss` directly. Installed pg-boss 9.0.3 src/{index,db,manager}.js opens the pool on start, guards SQL by opened state and can return null on no insert. | **High-confidence integration risk, untested here.** No independent producer startup was found. P/jobs/src/invitation-email.ts allows null and callers do not distinguish singleton suppression from no insertion. A worker sweep can mask the issue. Prove fresh-process producer insert before sweep, real consumption and shutdown. Do not make snapshot durability wait on indexing. |
| Worker schedule registration failures warn. P/jobs/src/idempotency.ts uses a process-local Set. apps/workers/src/handlers/index-document.ts checks generation but returns a stub result. | Guard alpha side effects with durable claims and outcomes. Test provider acceptance followed by worker death. Do not claim exactly-once email without provider support. Preserve all five §6 keys. Keep stub activity outside readiness and user promises. |
| scripts/dev-setup.sh sleeps five seconds and migrates the selected DB. scripts/health-check.sh checks API on 3000 and masks failures. Both are mode 100644 while .github/workflows/ci.yml invokes them directly. CI selects Node 22/pnpm 9 and starts core stores, but omits a production build, explicit mandatory DB mode and the Chrome fixture. | Linux execution and false greens are risks. Use an isolated CI target, executable or explicit shell invocation, bounded prerequisites, mandatory DB setup, build/lint and browser runs. A clean checkout must contain the fixtures. Never point development scripts at alpha. |

## 5. Security readiness assessment

These are minimum P0 controls for real user data. Findings describe inspected boundaries, without inferring an external exploit or an active compromise.

| Boundary | Evidence and required control |
|---|---|
| Release supply chain | `pnpm-lock.yaml`, root package scripts, `apps/web/package.json`, Compose and CI. Installed Next.js identified as 14.2.35. Three images float on latest and both core engine tags move. No current advisory assessment was performed. Inventory direct/transitive runtime dependencies, base layers and actions, check support and scan pinned artifacts on the release date. Require no unresolved critical or reachable high-severity issues. Review exceptions with an owner, expiry and containment. Use frozen builds, non-root apps, minimal writable paths and no secrets in layers. |
| Identity and edge | A/app.ts uses `cors()` and no explicit trusted proxy. A/routes/auth.ts uses production Secure, HttpOnly, SameSite Strict refresh cookies scoped to /api/v1/auth. A/middleware/auth.ts verifies stateless access JWTs. Verify approved internal access before registration, same-origin writes, strict allowed origins for HTTP and WS, cookie behavior through TLS, logout-all and offboarding. Enforce the chosen active-session cutoff in addition to refresh invalidation. No JWT in WS URLs. A/routes/ws-ticket.ts and C/ticket-verifier.ts must retain 30-second atomic single-use tickets at upgrade. |
| Rate and resource limits | A/middleware/rate-limiter.ts uses req.ip with separate INCR and EXPIRE. Behind one proxy clients can share a quota, and an interrupted first expiry can strand a key. Set narrowly trusted hops and scrub forwarding headers. Use expiring atomic quotas and explicit retry guidance. C/server.ts creates a noServer WebSocketServer without an explicit payload ceiling. C/access-dispatch.ts limits queue bytes and count but does not cap cumulative Y.Doc size. Enforce tested connection, frame, resulting document, awareness, queue and slow-reader bounds before resource exhaustion. |
| Secrets | P/config/src/env.ts validates independent production JWT/internal keys, SMTP and email key material, but still supplies store defaults, permits HTTP web URLs and uses shared configuration across processes. Require explicit production mode, canonical HTTPS web origin, private authenticated store URLs and least-privilege service-specific settings. No root MinIO keys or migration DSN in running apps. Use independent random JWT/internal values of at least 32 bytes in accepted encoding, separate 32-byte email key and versioned predecessors. Test textual SMTP_SECURE=false because boolean coercion can treat a nonempty string as true. |
| Rotation | Operators inventory, provision and revoke keys outside source control. Drain incompatible versions before synchronized service-key changes, test rejection of the old key and reconnect clients. JWT change invalidates access tokens but refresh sessions and open sockets need explicit handling. Retain decrypt-only email predecessors until all retained jobs and recovery sets are handled. Rehearse independent database, Redis, MinIO and SMTP rotation. |
| PostgreSQL | Local read-only catalog checks confirmed test role knowledge_app has no superuser, BYPASSRLS or CREATEROLE flags, cannot DELETE the audit parent or read the revision table, **can UPDATE schema_migrations** and has column UPDATE on documents.restore_epoch. The migration role app has all three elevated flags. 0004 grants broad existing-table privileges and a development login. 0014 gives pgboss schema rights. P/database/src/migrate.ts records filenames, not content hashes. Restrict ledger and epoch, verify all schema/object owners and grants, keep bootstrap credentials separate, and attest checksums before migration. Treat system-context GUC setters as trusted backend code. RLS cannot substitute for securing the role and connection. |
| Audit, privacy and logging | Local audit children were 2026_08, 09, 10 and default. §14/§16 operational requirements and §11 audit policy need a named partition owner. Verify rows landing in default, pre-create future monthly partitions, account for mixed workspace retention and legal holds. Default architectural audit horizon is one year. A/middleware/error-handler.ts sanitizes invitation paths but includes original URLs, P/config/src/logger.ts emits prefixed text plus metadata, and C uses raw console errors. Allowlist structured fields at edge, API, jobs and browser. Exclude query strings, tokenized paths, cookies, edit handles, auth/service headers, raw error bodies, document text and SQL parameters. Canary-test logs and health output. |
| Tenant/session isolation | Exercise two accounts in the same browser, cross-tenant document IDs and a shared workspace with explicit restrictions. Validate UI, API, RLS, historical bytes, internal commands, broadcast and audit together. Test corrupted storage, suspended tabs and suppressed storage events. Denied access must clear visible content and disable writes. Offline revocation cannot erase disconnected bytes. Enforce the established in-memory grant and managed-device controls. |

## 6. Performance and reliability validation programme

### Method and gate

Run only in an isolated, versioned rehearsal environment matching CPU, memory, volume type, TLS proxy, limits, roles and service versions. Seed synthetic documents and accounts. Record build hashes, route, timestamps, test sizes, resource limits, network distribution, sample counts and all failures. Preserve telemetry and fixtures for replay. No traffic to live user workspaces.

- **P0 capacity.** Run 10 active users across 100 documents, then 25, 50 and 101 distinct editors on one hot document plus two viewers. Repeat with five workspaces and ten active documents, at least 100 total editors, plus one restricted user per workspace. Validate both steady use and simultaneous reconnect with real ticket issuance. Repeat three times, with 5 minutes warm-up, 30 minutes measured and a separate 8-hour representative soak. Exercise small, 100 KiB and 1 MiB serialized docs up to the approved cap. P1 add a 24-hour soak and adjacent-node failure under load.
- **Traffic.** One edit per active user per second on average with jitter and short 5/s bursts. Mix 50% insert, 25% delete including deletion-only repair, 15% formatting and 10% undo/redo. Include overlapping selections, paste, cursor updates, idle tabs, title edits, move, checkpoint, restore and membership churn. Use browser clients for rendering and protocol clients for load, measure each separately. No ticket seeding in acceptance.
- **Measurement.** Match sender update IDs to authorized observer apply/paint timestamps on a synchronized clock or common monotonic harness. Record clock uncertainty, send→receive, send→visible, edit→commit, connection and ticket delays separately. Capture p50/p95/p99 per topology, run, document size and workload. Count lost/late samples explicitly. Do not pool away a failing run. Compare decoded structured state, formatting, delete sets and canonical SQL/MinIO heads after quiescence. Exclude no failed clients from the denominator.
- **Pass.** PRD edit propagation p95 **under 150 ms** for every supported workload including 101 editors. Report p99 and visible rendering separately. Proposed gates include no lost acknowledged work or unauthorized frames, convergence within 10 s of quiet, presence p95 under 500 ms and removal by 35 s, 99% of quiet saves acknowledged within 5 s, no indefinitely postponed active saves, event-loop delay p95 under 50 ms, pool wait p95 under 50 ms, sustained CPU and RSS below 80% of assigned capacity, no growing backlog and post-cooldown memory within 15% of warmed baseline. Record PostgreSQL lock waits, connections and WAL, Redis latency, evictions and traffic, MinIO errors and browser main-thread stalls. Investigate any breached gate before launch.
- **Availability.** Target 99.9% over rolling 30 days, approximately 43.2 minutes unavailable. A minute succeeds only if an authorized synthetic user can reach the UI, use the API, open a WS session, propagate an edit and verify durable readback within the declared probe deadline (proposed 30 s). Count missing samples and maintenance, document partial failures and distinguish planned drills on a separate environment. Require seven days of rehearsal with at least 99.9% successful minutes and no unexplained gaps. A seven-day run cannot establish a monthly SLA. D1 and D5 cover the single-host tradeoff.

Historical scope matters. T/live-revocation.test.ts seeds load tickets for one account. The last recorded 5.79 ms p95 and an earlier 528.07 ms outlier during contention motivate separate idle and loaded runs. T/distributed-room.test.ts and T/fixtures/cluster-node.ts isolate Redis clients and simulate lost responses locally. T/fixtures/offline-browser.ts uses simulated browser events. None establishes end-user network behavior.

### Failure matrix

Inject each fault before upload, between object PUT and SQL commit, or after commit before acknowledgement where applicable. Repeat three times with unique operation IDs and repeat one ambiguous operation using the original ID. For every case retain timestamps, errors, client state, object hashes, pointer/generation/epoch, versions, audit counts and queue outcomes. No unauthorized disclosure, no lost committed edits and no false confirmation are universal gates. Time bounds below start at dependency restoration unless stated otherwise.

| Scenario | Acceptance evidence |
|---|---|
| P0 collaboration restart and hard stop | Reopen through a fresh ticket within 60 s, restore exact last confirmed rich text, and warn for unconfirmed work. Test interrupted recovery and numbered saves with T/fixtures/recovery-writer.ts. No reliance on RAM surviving a hard kill. |
| P0 graceful shutdown | Under load reject new admissions and commands, return 503 while draining, finish healthy saves once within 60 s. With storage blocked for 120 s remain alive, signal blocked state within 10 s, recover and finalize once within 60 s. An isolated room must page and pause rollout. Rehearse actual container signals as well as T/fixtures/blocked-drain.ts. |
| P0 Redis outage and restart | Test 10 s and 60 s losses, restart with empty transient state and with configured persistence. No unverified admissions, unfenced writes or replay of consumed tickets. Verify safe UI status, correct SQL fence floor, resumed saves or explicit isolation within 60 s. Single-node behavior must be measured separately. |
| P0 PostgreSQL outage | Disconnect and stall pools during ACL changes and saves. No frame dispatched without current authority, no success on unknown commit. Verify dispatch rejection around the 2 s deadline and fresh-ticket recovery within 60 s. Committed revocation permits zero subsequent protected frames. Idle stale sessions close within 7 s under healthy DB with hints dropped. |
| P0 MinIO loss and corruption | Deny PUT, delay GET, lose PUT reply, remove access to one declared test object and supply an invalid digest in a disposable copy. No pointer to absent data, fallback to speculative text or false save. Retry safely within 60 s of return or quarantine corrupt lineage with an alert. |
| P0 network and client interruption | Exercise silent link loss, proxy timeout, offline tab, device sleep, reconnect storm and response loss. Show interrupted state within 30 s of silent loss, deny offline writes and cold launch, enforce expiry and fresh sync, reconnect within 60 s on a healthy link. Repeated restore/checkpoint yields one numbered row and event per intent. |
| P0 single-process restore and permissions | Race delete/format/title/save with restore, revocation and archive. Compare selected version, next head and client-visible result. No silent overwrite or unexplained reappearance. Verify stale edit proof denied and previously admitted work accounted for. |
| P1 distributed membership and transport | Run two independent hosts or network-isolated containers with matching IDs/origins, then mismatched maps, unavailable peers, TLS failures and wrong private key. Reject inconsistent startup or admission, never forward to an untrusted target or infer inactivity from timeout. No echo loops. All subscriptions gone within 15 s of healthy final eviction. |
| P1 owner loss and restore | Kill owner during PUT, after commit and during prepare. Keep one configured member absent, then replace it. Refuse unsafe commands while ordering is unknown. Require one valid writer, surviving-state reconciliation, one operation result, one audit and fresh clients within 60 s of full membership recovery. Prior-epoch frames and candidates never alter the new head. |
| P1 distributed Redis and revocation | Drop/delay updates and hints, then partition for 10 s and 60 s. Repair deletion-only differences within 10 s on healthy links, observe isolated candidates by 45 s where MinIO works, no isolated canonical writes. Reconcile and verify durable convergence within 60 s. Check revocation on both nodes and drain the owner while only a remote editor remains. |

## 7. Backup, disaster recovery and tooling

**Proposed P0 objectives.** Preserve all confirmed changes through ordinary process restart. For loss of the host, target a **joint RPO of 15 minutes and RTO of 2 hours** from declaration to verified reopening, subject to D5. A two-hour recovery can exhaust the monthly availability budget. Do not equate these objectives. No existing restore test or backup automation was identified that proves them.

| Asset | Plan and evidence |
|---|---|
| PostgreSQL | Retain §16 daily logical exports for portability plus physical base backups and continuous archived WAL for point-in-time recovery. WAL replay needs a compatible physical base. Capture role definitions, grants, sequences, extensions, audit partitions, queue schema, migration ledger and encrypted configuration separately. Verify archive continuity and restore identity before use. |
| MinIO | Protect both buckets, immutable attempt keys, legacy references and isolated candidates. Encrypted independent off-host copy with the §16 daily baseline, 30-day retention and replication or incremental capture fast enough for the joint objective. A daily copy alone implies up to approximately 24 h loss. Verify versioning/replication and encryption in rehearsal. Immutable naming alone cannot protect against operator deletion. |
| Consistency | Publish a signed or access-controlled recovery manifest with database recovery time/LSN, matching build, SQL hashes, bucket inventory, lengths, digests and required key versions. Only advertise a recovery point after every referenced object is present and verified off-host. Capture a later object inventory for an earlier database cut, preserve in-flight writes, fence candidate recovery and explicitly preserve legacy mutable bytes at the cut. Use a quiesced cut when unverifiable. Alert on joint lag. |
| Redis | §16 treats Redis as transient. Local Redis reported RDB save rules, AOF off, noeviction and a volume. Never restore stale tickets, leases, presence or ownership as truth. Verify fresh state after fencing old processes, revocation checks, invalidation of outstanding tickets, rate-limit reset handling and generation continuity. pg-boss state lives in SQL. |
| Secrets and audit | Escrow recovery keys independently, restrict restore access, audit operators and run test restores without live SMTP. Keep workspace history per approved policy and audit per §11 default and holds. Backup retention is distinct from user history and audit retention. |

**Restore drill before launch, after storage or migration changes and monthly thereafter**

1. Isolate a fresh network and empty stores. Record incident start, fence original writers and hold traffic and job delivery. Select a verified joint cut, preserve the original environment and manifest.
2. Restore role prerequisites and compatible database plus WAL to the cut. Restore protected object copies, trust and keys. Restore the matching application revision. Compare the migration set and checksums before any forward migration. Never reset an existing database to retry a failed migration.
3. Enumerate all document heads, history rows, archived records and legacy dependencies. Validate hashes and decode snapshots, check structure and expected text, audit/operation linkage, RLS, revision rows, epoch and sequence continuity. Quarantine ambiguity. Reconcile pending invitation claims and externally observed deliveries before re-enabling jobs.
4. Start clean Redis and one fenced writer. Exercise login, denied cross-tenant reads, fresh ticket, edit, save, restart, version retrieval and restore. Require 100% of referenced objects readable, zero missing or mismatched keys and measured joint RPO/RTO within D5. Record timings, owners and exceptions. Reopen only after independent sign-off.

**Orphan policy.** First deliver a read-only inventory and dry-run report. Mark current and historical SQL keys, legacy paths including null-generation lookups, retained backup/PITR manifests, in-flight uploads, all candidate prefixes, legal holds and unresolved incidents as protected. Track first/last seen, owner and reason. A missing live pointer is insufficient evidence of garbage. Require repeat consistent scans spanning the longest retention, restore, replication and retry windows, a reviewed allowlist, independently recoverable copies and an owner-approved procedure. Unknowns stay protected. No automated deletion in Phase 3.

## 8. Observability plan

Use the architecture’s structured stdout and Docker log collection plus minimal Prometheus/Grafana or the approved equivalent. A single internal dashboard with three views and an on-call destination suffices. Avoid raw user, document or workspace labels. Restrict diagnostic correlation IDs and never capture payloads. Proposed initial thresholds follow §16 where defined.

| View and signal | Alert and operator action |
|---|---|
| User path · edge/API success, latency, HTTP classes, ticket refusal, WS upgrades, open sockets and reconnects | Page after two failed minute probes or >1% unexpected errors for 5 min. Split 401/403/429 from 5xx, check proxy, quotas and origin before scaling. |
| User path · client propagation p50/95/99, cursor latency, disconnect and revocation delay | Investigate p95 ≥150 ms for 5 min, idle eviction >7 s or reconnects >2× warm rate. Any unauthorized frame is an immediate incident and write freeze. |
| Durability · active, dirty, failed, retrying and isolated rooms, oldest unsaved age, save latency and publication outcomes | Page on any isolation, integrity failure, blocked drain or false acknowledgement. Warn at dirty age 10 s, page at 60 s. Compare PUT, SQL, fence and acknowledgement stages before any restart. |
| Durability · lease renewals, losses, owner transitions, sync rounds, lag, epoch drops and candidates | Alert on an ownership conflict immediately or two missed vector rounds on healthy links. Track candidate age and merge failures. Suspend restores until ordering is verified. |
| Capacity · API/collab/worker pool in-use, idle, waiting, query and lock latency, Redis RTT, errors and evictions, process heap/RSS, event-loop delay, CPU and disk | Warn at sustained 80% capacity or wait/event-loop p95 >50 ms for 5 min. Page on disk >90%, repeated OOM or Redis evictions. P/database/src/client.ts sets max 20 per runtime pool and 5 migration connections. Local PostgreSQL limit is 100. Budget pg-boss, backups and admin headroom too. |
| Operations · worker heartbeat, schedule freshness, depth, oldest job, claims, retries and permanent failures | Alert on heartbeat absent 2 min, oldest invitation >5 min, recurring sweep absent three intervals, terminal delivery failure or depth >1,000. Inspect outcomes before resending. |
| Operations · backup watermark, WAL continuity, object replication, certificate and key expiry, partition coverage | Warn at 10 min joint lag and page at 15 min. Alert on backup/restore failure, expiring credentials within 14 days, default-partition growth or no next partition. |

P0 evidence includes a synthetic incident for each critical alert class, receipt within five minutes, named responder and fallback, tested runbook links and redaction checks. Liveness must not depend on optional AI or a transient storage outage. Readiness must describe what can actually be admitted.

## 9. Frontend acceptance assessment

This is a source walkthrough of the shipped paths and prior fixture coverage. The two-tab harness is valuable but does not navigate the complete deployed Next application. Run this checklist through the real HTTPS edge with synthetic users, two browser engines, multiple tabs and a shared device. Record screenshots with synthetic data only, expected status, audit reference and failure recovery for each row.

| Check | Current path and concern | Pass condition |
|---|---|---|
| [ ] Registration, verification, login | W/app/(auth)/{register,verify-email,login}/page.tsx, W/contexts/AuthContext.tsx and A/routes/auth.ts. Registration can establish a login before email delivery completes. | Approved testers only. Verify duplicate registration, throttling, failed delivery, resend, expired/used verification link, safe return URL, refresh after reload, logout and logout-all including network failure. No misleading confirmation of remote logout. |
| [ ] Workspace creation and switching | W/app/(app)/workspaces/new/page.tsx, W/contexts/{WorkspaceContext,DocumentNavigationContext}.tsx. Refresh can retain stale navigation on transient error. | New workspace opens with owner capabilities. Empty/error states are actionable. Switch rapidly between tenants, revoke membership and reuse the browser. No stale title, tree, cursor or content crosses scopes. |
| [ ] Invitations and membership | W/app/invitations/[token]/page.tsx, W/app/(app)/workspaces/[workspaceId]/members/page.tsx and W/components/members/InviteMemberModal.tsx. Email Sent label needs to reflect provider acceptance only. | Real controlled SMTP inbox receives the invitation. Test wrong account, unverified address, role boundaries, expired, revoked and reused links. Resend replaces the previous credential. Distinguish queued, accepted, failed and membership accepted. |
| [ ] Document hierarchy | W/contexts/DocumentNavigationContext.tsx, A/lib/document-service.ts `getAncestryDepth`, `moveDocument` and archive paths. | Create, nest, rename, move, archive and restore. Invalid depth, cycles, denied ancestors, cross-workspace moves and conflicting moves fail with useful feedback and no ghost nodes. |
| [ ] Editing and presence | W/components/editor/{DocumentEditor,EditorStatusBar}.tsx, editor/extensions/index.ts, W/hooks/useCollaboration.ts. Presence is advisory. | Two identifiable users see cursors, selections, concurrent formatted edits, undo and deletion. Viewer can observe only. Disconnect and expiry remove stale presence. No user-supplied identity becomes authorization. |
| [ ] Persistence and failures | DocumentEditor `handleManualSave` flushes recovery and separately queues title save. W/components/documents/DocumentHeader.tsx `handleCreateVersion` creates history. These are different actions. | Explain each action. “Saved” requires confirmation for the relevant body and title. Show delayed, disconnected, interrupted and failed state with keyboard-accessible recovery. Blocked writes and revocation must never look saved. |
| [ ] History and restore | W/components/documents/VersionHistoryPanel.tsx calls `handleRestoreVersion` directly from preview while list restore uses confirmation. W/lib/api.ts `createVersion` and `restoreVersion` omit operation IDs. No recurring auto_interval producer was found despite §5. | Confirm destructive intent consistently, identify the target, warn about unconfirmed work, disable concurrent submissions and reuse one UUID through ambiguous retries. Verify exact version, author, formatting, new history row and fresh client content. D7 defines interval scope. |
| [ ] Permission management | W/components/documents/DocumentPermissionsModal.tsx and W/app/(app)/workspaces/[workspaceId]/documents/[documentId]/page.tsx gate actions using capabilities. | Owner retains access. Restricted admin cannot recover their own content. Creator-editor can manage only permitted targets. No admin promotion by document grant. Test denial while the editor, history or modal is open, and ensure regrant requires fresh access. |
| [ ] Offline and errors | W/lib/{read-cache,collab-provider,api}.ts, W/hooks/useCollaboration.ts. Disconnect may immediately display reconnecting. Device storage and timer behavior vary. | Visible read-only banner, no PATCH or upload from offline edits, verified confirmed copy only, no cold reopening, expires within 15 minutes or earlier token expiry. Recheck on wake, switch, logout, denial and reconnect. Show distinct 403/409/429/503 guidance without raw internals. |

## 10. Prioritized workstreams

P0 blocks the internal cohort. P1 blocks broader beta and is promoted to P0 when its feature or topology is selected. P2 is optional operational improvement. Each row is an independently reviewable change set. File references use the prefixes in §2. The named scenarios in §§5–9 form part of each row's acceptance contract. Before changes, capture a failing regression or missing control. After changes, run the affected focused cases and §12 gates. No new service or dependency is authorized by this plan.

| ID, priority and objective | Existing problem, files and implementation | Dependencies and security | Regression and acceptance | Deployment and rollback |
|---|---|---|---|---|
| A · P0 Reproducible release | Untracked code, incomplete CI and build inputs. Root package.json, turbo.json, .github/workflows/ci.yml, scripts and app manifests. Inventory files, verify checksums, build four immutable artifacts, pin inputs and require mandatory database tests. | D1. Review credentials, provenance, production dependency/image scans and build context. | Clean Linux checkout builds, lints, typechecks and runs all applicable tests. Missing DB or artifact fails CI. Record hashes, scan result and tested configuration. | Promote one manifest. Withdraw rejected artifacts and retain the last compatible set. |
| B · P0 Protect data authority | Ledger, epoch and default-grant gaps in P/database/src/{client,migrate,document-access}.ts and migrations 0004, 0014, 0016–20. Design additive grant/guard corrections, audit partitions, explicit migration identity and catalog assertions. | A, D3, D6. Preserve RLS, system-only publication, append-only audit and transaction scope. | Rehearse empty and populated upgrade. Runtime cannot change ledger, epoch or audit history outside approved system operations. T/document-authority.test.ts, audit coverage and real-role security cases pass. | Verified backup before promotion. Apply once while quiescent. Stop on drift, use reviewed forward repair or matched restore. Never relax grants to roll back. |
| C · P0 Secure deployment and health | Missing app packaging, TLS and core readiness. Compose, .env.example, P/config/src/env.ts, apps/web/next.config.js, A/{app,server,routes/health}.ts, C/{index,server,health}.ts. Implement §3 startup, private routing, health contracts, timeouts and shutdown hooks. | A, B, D2–D3. Protect internal key, operator endpoints and data volumes. | Core stack starts without AI or development env. TLS and private command checks pass. Wrong target, absent bucket, unreachable DB and unhealthy writer fail readiness. No routine dependency loss causes a restart storm. | Bring up dark, then canary. Close ingress on failure and restore prior manifest, compatible secret set and network boundaries. |
| D · P0 Identity and access lifecycle | Proxy quotas, active-session cutoff, stale authority and request logging. A/middleware, A/routes/{auth,ws-ticket,documents}.ts, C/{access-dispatch,version-authority,live-edit,server}.ts, P/auth and W/contexts. Implement §5 limits, revocation ordering, redaction and session policy. | B, C, D4. Preserve single-use upgrade tickets and PostgreSQL checks. | T/live-revocation.test.ts plus real proxy, shared NAT, lost notification, in-flight publication, expiry, sign-out and cross-tab tests. No stale protected dispatch or leaked canary. | Coordinated API/WS/web release. Invalidate stale sessions, pause access and revert to a compatible protected build only. |
| E · P0 Durable edits and cache | Confirmation gap, restore races, ambiguous retries and potentially unbounded drain. C/{room-manager,snapshot-service,server}.ts, P/storage/src/snapshots.ts, W/lib/{collab-provider,read-cache,api}.ts and editor components. Bind cache to verified generation/bytes, bound save age, add stable operation identity and guarded restore UX. | B–D, D7. No offline writes, automatic stale replay or silent forced stop. | T/cross-instance-fencing.test.ts, T/fixtures/{blocked-drain,recovery-writer,offline-browser}.ts and §6 single-node faults. Block PUT before late join. Require exact confirmed readback after restart and no duplicate history. | Drain before switching protocol. Keep compatible reader, objects and ledger. Disable affected command or freeze writes if ambiguous. |
| F · P0 Invitations and workers | Producer initialization, null enqueue, SMTP parsing and claims. P/jobs/src/{boss,invitation-email,idempotency}.ts, A/lib/invitation-service.ts, apps/workers/src/{main,handlers/*}.ts. Start and stop producer pools deliberately, check queue outcome, expose sweep health and protect delivery claims. | B, C, D3, D8. Keep payloads encrypted and sender permissions narrow. | Worker off then on, duplicate invocation, restart after provider acceptance, failed queue and delayed sweep. Verify one valid active invitation, observable outcome, safe retry, no false sent state or raw token in logs. | Enable consumers before mail ingress. On failure pause issuance, preserve jobs, claims and old keys, reconcile before resuming. |
| G · P0 Recoverable data | No demonstrated matched backup. P/database/src/migrate.ts, P/storage/src/snapshots.ts, C/snapshot-service.ts, operational runbooks. Implement §7 manifest, encrypted independent backups and restore rehearsal. | B, C, E, F, D5–D6. Separate restore and deletion privileges. | Fail rehearsal for missing bytes, wrong encryption key or ledger drift. Pass RPO/RTO drill and full reference, permission and audit reconciliation. | Enable protection before real users. On tooling failure retain all copies, suspend promotion, restore last verified chain in isolation. |
| H · P0 Operable service | Partial health, no proven dashboards or paging. P/config/src/logger.ts, A/middleware/error-handler.ts, C/{room-manager,cluster,access-dispatch}.ts, workers and DB pools. Deliver §8 views, alert routing and incident procedures. | C, D, F, D9. Private access, redaction and bounded labels. | Synthetic failures trigger expected pages, no secrets, on-call acknowledgement and evidence of recovery. | Enable before soak. Fall back to audited manual checks during repair and halt expansion while visibility is impaired. |
| I · P0 Capacity and recovery qualification | Local seeded benchmark does not traverse ingress. T/{live-revocation,distributed-room,cross-instance-fencing}.test.ts, browser fixtures and target services. Implement §6 controlled replay and fault programme. | C–H, D1, D9. Isolated data, bounded test scope and explicit stop conditions. | All P0 workloads and faults pass, including 101 editors, per-run p95, 8 h soak and seven-day rehearsal. Publish latency distributions, resource peaks, errors and reconciliation evidence. | Synthetic rehearsal first. Abort on isolation failure, restore the test environment from a verified set and repeat failed gates. |
| J · P0 User acceptance and rollout | Separate harness misses integrated UX. W/app, W/components, W/contexts, W/hooks, W/lib and T/fixtures/offline-client.tsx. Address §9 findings and rehearse incident communication. | D–I, D7–D9. Synthetic personas, explicit data classification, no real records before approval. | All §9 rows signed by tester and owner, including accessibility, restricted roles and useful recovery messages. No open P0 issue. | Invite a two-user pilot after approval, then the named cohort. Freeze invitations and follow §13 on regression. |
| K · P1 Distributed qualification | C/{cluster,presence,server}.ts, T/distributed-room.test.ts and fixtures/cluster-node.ts. Verify common membership, lease renewal, barriers, owner replacement, transfer limits, remote-only drain and recovery at scale. | E, G–I, D1–D2. Promote to P0 before any concurrent process deployment. | All distributed rows in §6 with real private network faults and 24 h soak. No split ownership or old-epoch resurrection. | All nodes quiescent for membership change. Roll back by draining the entire set then enabling one compatible writer. |
| L · P1 Broader operations | Compose optional probes, CI, worker retry and retention runbooks. Validate image-native probes, recurring partition creation, durable idempotency for enabled handlers and longer capacity tests. | A, F–I. No AI processing. Keep §6 identities and private service boundaries. | Optional outage leaves core green. Separate optional readiness works when enabled. Partition rollover and duplicate/restart tests pass. | Stage separately. Disable optional checks or handlers and retain core health and durable records. |
| M · P2 Operational efficiency | Manual evidence assembly and inventory costs. Storage inventory, dashboards and release scripts. Automate read-only drift summaries and drill reports, consider §16 optional tracing. | G, H, D6. No automatic deletion, payload traces or external export. | Reports match a manually verified inventory and redaction tests. | Read-only rollout. Disable automation and retain manual checks. |

For F and L preserve `index.document = document_id + version` (committed generation where present), `embed.document = document_id + chunk_index + content_hash`, `ai.suggest = document_id + version + type + prompt_hash`, `permissions.sync = document_id + sorted(user_ids) + action` and `snapshot.compact = document_id`. No stub is promoted to an AI feature.

## 11. Dependencies and execution order

1. Resolve D1–D4 for the candidate. Start A, then B and C. Design backup, alert and UAT evidence in parallel without touching user data.
2. D and F can proceed independently once their prerequisites hold. E uses D's revision and session contract. Resolve D5–D9 before operational rehearsal.
3. Begin H instrumentation alongside service work, complete G and H after E/F. Start I only with telemetry, protected test stores and an assigned responder. Run K here too if distributed mode is selected.
4. Prepare J scenarios early. Complete J against the exact I-qualified artifact. Any code or configuration correction reopens affected downstream gates. L and M are outside the default alpha critical path.

## 12. Acceptance criteria and evidence pack

From a clean reviewed revision use a disposable isolated PostgreSQL 16 database with separate roles, Redis 7 namespace and synthetic MinIO buckets. Pin test environment values explicitly as in PHASE_2_HANDOFF.md. Never reuse alpha credentials for CI. Proposed gate sequence for future execution only.

```powershell
$env:REQUIRE_DB = '1'
pnpm db:migrate
pnpm build
pnpm lint
pnpm typecheck --force
pnpm test
pnpm test:security
pnpm test tests/integration/distributed-room.test.ts
```

Run the separate Chrome fixture using the command in PHASE_2_FINAL_REPORT.md. Then repeat the actual deployed UI journeys and §6–9 rehearsals. Require successful exits, no unexplained count reduction, skips, early returns, setup failures or timeouts, and no weakened assertions. Archive per-file counts, versions, migration hashes, environment fingerprints without secrets, raw percentile distributions, recovery timings and signed findings. Historical 995/29/24 are comparison points. Require all P0 workstream evidence and residual-risk ownership, not a particular inflated test count.

## 13. Risks and rollback strategy

| Trigger | Immediate containment | Reopen only when |
|---|---|---|
| Cross-workspace visibility, stale write, exposed secret or missing success audit | Stop affected access and writes, detach public routes, preserve restricted evidence and rotate impacted credentials. | Scope and affected users identified, corrective test passes, credentials and sessions contained, security owner approves. |
| Lost confirmation, divergent bytes, unknown epoch or pointer drift | Stop admissions and restores. Retain processes, objects, logs and candidates. Identify last jointly verified state. | Independent readback and history comparison pass. Reconcile admitted work under verified authority. Never promote an isolated candidate by hand. |
| Saturation, repeated lease failure, unavailable store or blocked drain | Cap new sessions, notify users, keep dependencies available, restore service and verify outstanding saves. | Error and latency gates recover and every dirty or isolated room is accounted for. No blind restart or forced cleanup. |
| Failed migration or deployment | Quiesce, inspect migration transaction and ledger, retain backups and code version. | Roll forward under review or restore a matched copy in isolation with explicit approval for any loss. Never downgrade schema in place or start legacy mutable writers. |

On a build-only rollback restore a compatible whole release set, invalidate incompatible tickets, refresh web assets and confirm private command compatibility. Fence old writers before routing. The pilot expands only after a proposed 48 hours of healthy evidence. A rollback exercise is itself a P0 test.

## 14. Internal alpha release checklist

- [ ] Owner records D1–D9 dispositions, data scope, named approvers, support window and stop authority.
- [ ] Reviewed revision includes all intended files and only those files. Reproducible build, scan and mandatory suites pass.
- [ ] Migration rehearsal, real-role checks, audit coverage, checksum verification and rollback drill signed.
- [ ] TLS, internal access, origin, service isolation, credential rotation and redaction tests pass.
- [ ] Core stack cold-starts without AI, reports accurate readiness and drains safely under failure.
- [ ] Invitation, worker delivery and replay outcomes verified with controlled SMTP.
- [ ] Matched off-host backup restored successfully. No missing objects. Recovery objectives met.
- [ ] Load, fault, availability and alert gates pass. Distributed mode disabled or K passed.
- [ ] Complete §9 browser checklist, tester guidance on offline limits, incident contact and rollback communications approved.
- [ ] Release owner, operations, security and QA sign the same evidence pack before pilot. No P0 waiver implied by this document.

## Appendix A. Working-tree review register

The paths below are the pre-plan status inventory, including historical context files. M means modified tracked and U means untracked. Group references point to the review and future verification scope. The two new planning documents are excluded.

### Configuration and rollout · A/C/D

- M `.env.example`
- M `apps/api-server/src/server.ts`
- M `docs/ARCHITECTURE.md`
- M `packages/config/src/env.test.ts`
- M `packages/config/src/env.ts`
- M `packages/email/src/__tests__/transport-factory.test.ts`

### API, requests, identity, authority and audit · B/D/F

- M `apps/api-server/src/lib/audit.ts`
- M `apps/api-server/src/lib/document-permission-service.ts`
- M `apps/api-server/src/lib/document-service.ts`
- M `apps/api-server/src/lib/document-version-service.ts`
- M `apps/api-server/src/lib/workspace-service.ts`
- M `apps/api-server/src/middleware/require-document-access.ts`
- M `apps/api-server/src/middleware/rls.ts`
- M `apps/api-server/src/routes/auth.ts`
- M `apps/api-server/src/routes/documents.ts`
- M `apps/api-server/src/routes/invitations.ts`
- M `apps/api-server/src/routes/workspaces.ts`
- M `apps/api-server/src/routes/ws-ticket.ts`
- M `packages/auth/src/login.ts`
- M `packages/auth/src/registration.ts`
- M `packages/auth/src/tokens.ts`
- M `packages/auth/src/verification.ts`
- M `packages/database/src/client.ts`
- M `packages/database/src/index.ts`
- M `packages/database/src/scoped-db.ts`
- M `packages/database/src/types.ts`
- M `packages/redis/src/pubsub.ts`
- U `packages/database/src/audit.ts`
- U `packages/database/src/document-access.ts`

### Recovery, transport and distributed ownership · D/E/K

- M `apps/collab-server/src/index.ts`
- M `apps/collab-server/src/room-manager.ts`
- M `apps/collab-server/src/server.ts`
- M `apps/collab-server/src/snapshot-service.ts`
- M `apps/collab-server/src/ticket-verifier.ts`
- M `packages/storage/src/snapshots.ts`
- U `apps/collab-server/src/access-dispatch.ts`
- U `apps/collab-server/src/cluster.ts`
- U `apps/collab-server/src/live-edit.ts`
- U `apps/collab-server/src/presence.ts`
- U `apps/collab-server/src/version-authority.ts`

### Web lifecycle and worker behavior · D/E/F/J

- M `apps/web/src/app/(app)/workspaces/[workspaceId]/documents/[documentId]/page.tsx`
- M `apps/web/src/components/documents/DocumentPermissionsModal.tsx`
- M `apps/web/src/components/editor/DocumentEditor.tsx`
- M `apps/web/src/components/editor/EditorStatusBar.tsx`
- M `apps/web/src/contexts/AuthContext.tsx`
- M `apps/web/src/contexts/DocumentNavigationContext.tsx`
- M `apps/web/src/contexts/WorkspaceContext.tsx`
- M `apps/web/src/hooks/useCollaboration.ts`
- M `apps/web/src/lib/api.ts`
- M `apps/web/src/lib/collab-provider.ts`
- M `apps/workers/src/handlers/index-document.ts`
- U `apps/web/src/lib/read-cache.ts`

### Schema and rollout order · B/G

- U `packages/database/migrations/0016_committed_recovery.sql`
- U `packages/database/migrations/0017_effective_document_permissions.sql`
- U `packages/database/migrations/0018_audit_privileges.sql`
- U `packages/database/migrations/0019_workspace_access_revision.sql`
- U `packages/database/migrations/0020_restore_epoch.sql`

### Protocol, editor and worker regressions · E/F/J

- M `apps/collab-server/src/__tests__/collab-persistence-failures.test.ts`
- M `apps/collab-server/src/collab-restore.test.ts`
- M `apps/collab-server/src/collab-server.test.ts`
- M `apps/collab-server/src/collab-write-enforcement.test.ts`
- M `apps/collab-server/src/snapshot-service.test.ts`
- M `apps/web/src/__tests__/collaboration.test.ts`
- M `apps/web/src/__tests__/document-editor.test.ts`
- M `apps/web/src/__tests__/document-lifecycle.test.ts`
- M `apps/web/src/__tests__/document-permissions.test.ts`
- M `apps/web/src/__tests__/document-persistence.test.ts`
- M `apps/workers/src/workers.test.ts`
- U `apps/web/src/__tests__/offline-read.test.ts`

### Integration and security regressions · B/D/E/H/I/K

- M `tests/integration/audit-coverage.test.ts`
- M `tests/integration/auth-flow.test.ts`
- M `tests/integration/cross-instance-fencing.test.ts`
- M `tests/integration/document-api.test.ts`
- M `tests/integration/document-permissions.test.ts`
- M `tests/integration/document-service.test.ts`
- M `tests/integration/document-versions.test.ts`
- M `tests/integration/t4-remediation-round2.test.ts`
- M `tests/integration/t5-permissions-viewer.test.ts`
- M `tests/integration/version-checkpoint-permissions-bugfix.test.ts`
- M `tests/integration/ws-fail-closed.test.ts`
- M `tests/security/invariant-5-audit-completeness.test.ts`
- M `tests/security/null-workspace-audit-rls.test.ts`
- U `tests/integration/distributed-room.test.ts`
- U `tests/integration/document-authority.test.ts`
- U `tests/integration/live-revocation.test.ts`

### Independent processes and browser fixtures · I/J/K

- U `tests/integration/fixtures/blocked-drain.ts`
- U `tests/integration/fixtures/cluster-node.ts`
- U `tests/integration/fixtures/live-edit.ts`
- U `tests/integration/fixtures/offline-browser.ts`
- U `tests/integration/fixtures/offline-client.tsx`
- U `tests/integration/fixtures/recovery-writer.ts`
- U `tests/integration/fixtures/revocation-node.ts`

### History and approvals · §§1–2

- U `PHASE_1_VERIFICATION_REPORT.md`
- U `PHASE_2_DECISIONS.md`
- U `PHASE_2_FINAL_REPORT.md`
- U `PHASE_2_HANDOFF.md`
- U `PHASE_2_IMPLEMENTATION_PLAN.md`
- U `PHASE_2_PROGRESS.md`
- U `docs/INITIAL_CODEBASE_AUDIT.md`
