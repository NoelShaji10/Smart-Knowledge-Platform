# Phase 3 · Decision register and outstanding approvals

28 December 2026 · [Roadmap](PHASE_3_IMPLEMENTATION_PLAN.md) · 3A authorized

## D1–D9 dispositions

Use Option A throughout, as directed for this revision. These are planning defaults. The owner approved 3A implementation. Operational acceptance and release remain open. Preserve all [approved Phase 2 constraints](PHASE_2_DECISIONS.md). The alternative analyses below explain tradeoffs if a choice is revisited.

| ID | Option A direction | Engineering consequence | Deferred proof |
|---|---|---|---|
| D1 | Single VM, one collaboration process | Disable distributed mode by default and prevent overlapping writers | B01, B10 |
| D2 | Separate containers, private networking and TLS | Validate build inputs, listener separation and package contracts locally | B01–B02 |
| D3 | Separate provisioning, migration, runtime and backup identities | Test least privilege and secret isolation with disposable identities | B02–B03 |
| D4 | Explicit server-side session termination | A05 requires R1 design approval | B03 |
| D5 | Joint 15-minute RPO and 2-hour RTO | A13 proves local restore and measures elapsed time only | B05 |
| D6 | Conservative retention and read-only inventory | No automatic deletion. Resolve R2 separately | B03, B05 |
| D7 | Automatic durable recovery, explicit and session-end checkpoints | A07–A08 and A12. Defer interval-created numbered versions to a later product phase | B04 |
| D8 | Controlled real SMTP before onboarding | A09 uses local simulated delivery only | B06 |
| D9 | Internal monitoring and structured logs | A14 instruments locally | B07–B09 |

## Design choices approved 28 December 2026

| ID and timing | Alternatives and tradeoffs | Recommendation and effect of delay |
|---|---|---|
| R1 · Before A05 changes session state or token contracts | Bind a stable session identifier to an existing refresh family with authoritative PostgreSQL validity checks, or introduce a dedicated PostgreSQL session record with explicit revocation state. Reuse limits schema growth but rotation and expiry need careful treatment. Dedicated state makes termination explicit but adds migration, locking and cleanup. | Prefer a dedicated session record bound to the refresh family, shared by access tokens, ticket issuance, upgrade and established dispatch. Validate using the existing PostgreSQL gate and Redis hints only for acceleration. Approve scope, expiry, lock order, legacy forced reauthentication and cutoff before implementation. Proposed cutoff is zero protected work admitted after committed termination, idle close within 7 s on healthy dependencies. Delay holds A05 remediation, never A01–A04 investigation. |
| R2 · Before changing audit semantics or certifying A04 coverage | Retain one transactional publication event with the responsible actor and accurate system attribution, or require a durable contributor record for each admitted edit. Publication attribution is cheaper but cannot prove who made each change. Edit-level attribution adds volume, privacy, retention and schema costs. | Prefer publication-level FR-13 evidence for alpha, with truthful distinction between saver and contributors. Owner must confirm sufficiency. If per-edit attribution is required, return a bounded design for approval before adding storage. Delay holds attribution sign-off. Race investigation and existing-event checks can proceed. |
| R3 · Before A08 changes single-process restore behavior | Reuse W5 ordering semantics locally, pausing admission, persisting admitted work, replacing the head and renewing sessions, or retain a live-room transaction with an explicit serialization boundary and continue existing sessions. The first interrupts users but separates epochs. The second avoids reconnects but requires proof that queued edits cannot resurrect old content. | Recommend the first with a clear warning and retry identity. Phase 2 documents distinct single-process behavior. Confirm the change before altering it. Delay holds A08 remediation. Distributed Option A stays fixed. |

Any new architecture, guarantee of forced-kill survival, new snapshot format or extension beyond these choices returns to the owner under AGENTS.md. Operational decisions about named responders, approved cohort/data, addresses, certificate custody, key rotation, off-host destination, recovery loss acceptance and launch time belong to 3B. They do not gate 3A. The two-hour recovery target can exceed the 43.2-minute monthly downtime budget. The owner must accept that exposure or require a different qualified design before release.

## Persistent decision log

| Date | Decision | Status and evidence |
|---|---|---|
| 28 Dec 2026 | D1–D9 Option A | User-directed scope revision for planning |
| 28 Dec 2026 | R1, R2, R3 | Approved with Phase 3A implementation. Use dedicated session records bound to refresh families, publication-level audit attribution and single-process restore with pause, persistence and session renewal. |
| 28 Dec 2026 | A01 fixture isolation | Preserve the committed Git inventory separately from the working tree. Verify the specific mock job and defer the full-batch worker investigation to A09. No change to D1–D9 or R1–R3. |
| 28 Dec 2026 | A02 ledger | Restrict all runtime ledger access, fail on ownership drift, grant backup SELECT separately. Verified disposable role split. Existing local bootstrap uses elevated app. Production identity qualification remains in 3B. D1–D9 and R1–R3 unchanged. |
| 28 Dec 2026 | A03 restore epoch | Separate row trigger preserves 0017 and trusted system publication. No changes to Phase 2 trust model, D1–D9 or R1–R3. |
| 28 Dec 2026 | A04 ordering and R2 | Lock document before workspace revision and re-read rights. Attribute publications to the authenticated actor or known writer, otherwise null. Keep historical rows. D1–D9, R1–R3 unchanged. |
| 28 Dec 2026 | R1 offboarding and lifetime | Owner explicitly chose operator-only PostgreSQL account disable with atomic all-session revocation and denial until re-enabled. Successful token rotation extends the rolling family deadline. |
| 28 Dec 2026 | A05 R1 enforcement | 0023 implemented. Account → family → refresh locking. Protected WS batches partitioned by user, family and JWT deadline under a shared family lock. Existing DB and ticket paths, no JWT in WS URL. Unchanged D1–D9 and R2–R3. |
| 28 Dec 2026 | A06 cache proof | Optional 32-byte digest on existing revision acknowledgements. No snapshot format change. Cache only matching bytes with current scoped grant. Old unproven stores retired. D1–D9 and R1–R3 unchanged. |
| 28 Dec 2026 | A07 bounded capture | Keep quiet debounce, cap healthy scheduling at four seconds to meet five-second capture target. No parallel saves or numbered interval versions. D1–D9 and R1–R3 unchanged. |
| 28 Dec 2026 | A08 R3 | The pre-restore save uses the existing recovery path. Publish one numbered restore then retire prior peers. Lost replies require epoch revalidation. UUIDs are retained for same-tab retries. No change to D1–D9 or R1–R3. |
| 28 Dec 2026 | A09 owner response | Hold known ambiguous sends for manual review. Retain automatic expired-claim takeover after a crash with possible duplicate physical email. Use existing terminal delivery status with SMTP_OUTCOME_UNKNOWN. D8 real mail stays deferred. |
| 28 Dec 2026 | A10 | D9 unchanged. Keep optional diagnostics operator-invoked via local shell only. Public health returns readiness and collaboration persistence counts, with separate process liveness. HeadBucket checks visibility without writing probes. |
| 28 Dec 2026 | A11 lint tooling, pending owner | Existing .eslintrc.js requires two uninstalled development packages. Request scoped exception for pinned @typescript-eslint/parser and @typescript-eslint/eslint-plugin plus lockfile dependencies. No rule weakening or dependency changes pending approval. |
| 29 Dec 2026 | A11 approved | Owner approved the next task and remaining engineering phase. Pin the two missing dev tools to 8.46.4. Keep existing ESLint rules, lockfile, security gates and 3B boundary. |
| 29 Dec 2026 | A11 local verification | Keep pg-boss bootstrap in provisioning, runtime denied DB CREATE. Images use an offline frozen install. Keep performance tests separate from builds. No exception granted for residual scan or production gates. |
| 29 Dec 2026 | A12 | Wait for session initialization before consuming a verification link. Gate checkpoints on confirmed title and body, allow same-tab restore retry, and distinguish provider acceptance from delivery. No change to R1–R3 or D7–D8. |
| 29 Dec 2026 | A12 | Local image and Chrome gates complete. Deployed UAT remains open. |
| 29 Dec 2026 | A13 | D5–D6 unchanged. Disposable quiesced recovery only, every object remains protected. |
| 29 Dec 2026 | A14 | D9 unchanged. Local numeric summaries on service logs only, no public metrics or hosted services. |
| 29 Dec 2026 | A15 | Engineering exit only. Preserve prior decisions, outstanding scans, loaded timings and deferred operational gates. No deployment or new product scope. |
| 29 Dec 2026 | Owner approval of Phase 3A | Accepted the local engineering checkpoint in PHASE_3A_FINAL_REPORT.md. All Phase 3B gates remain open. Further product scope requires separate direction. |

Append the dated owner response, scope, affected workstreams, implementation choices and evidence after each workstream. Record unchanged decisions explicitly. Never infer consent from inactivity.

## Option analysis and operational implications

### D1 · Cohort, topology and availability

**Issue.** Architecture §16 specifies one VM with 8 CPU and 32 GB RAM for roughly ten users and 100 documents. A single host can fail. The PRD targets 100+ simultaneous editors and 99.9% uptime. Historical localhost tests cannot establish either deployed target.

- **A · Single collaboration process on the §16 VM.** Smallest operational surface and no distributed command dependency. A process restart interrupts all editors and the VM remains a single failure domain. Begin with two testers and cap expansion at ten named users. Keep both cluster variables unset and prevent overlap during updates.
- **B · Multiple collaboration processes with fixed membership.** Exercises owner replacement and cross-node propagation earlier. Requires B10 before launch, matched membership, private TLS, simultaneous cutover and fault rehearsal. Multiple processes on one VM do not survive host loss. A second host or other departure from §16 alpha topology needs explicit architecture approval.

**Planning choice A.** Treat 99.9% as a measured rolling objective. Require the 101-editor qualification even for the smaller cohort. If availability is contractual from day one, delay launch until an approved failure-domain design and sufficient observation establish it. **Delay cost.** Packaging, sizing, load evidence and the release-blocking status of B10 remain unsettled.

### D2 · Ingress, service placement and TLS

**Issue.** The collaboration server accepts literal private bind addresses. The internal client rejects ordinary Compose DNS names. Loopback inside a separate API container cannot reach the collaboration container. The current Node listeners use HTTP.

- **A · Separate containers on a restricted Compose network.** Choose an approved nginx or Caddy edge, one internal browser origin and stable private IPs. Provide a private TLS endpoint with trusted IP certificate identity and a restricted local hop to the listener. Only API and approved peers may reach commands. This isolates lifecycle and limits ingress but requires address management, certificate automation and explicit hop-by-hop verification against §14.
- **B · Colocate API and collaboration in a shared network namespace.** Allows a loopback command path and less address management. Couples port space and restart behavior and weakens separation. Document any local cleartext exception to the TLS requirement before use.

**Planning choice A.** Assign internal DNS, certificate renewal, private network firewall and log ownership. Resolve the TLS boundary for every hop before deployment. Do not relax private-origin validation or publish port 3003. **Delay cost.** Cannot verify secure cookies, WSS, proxy rate limits, private commands or the final browser build.

### D3 · Credential custody and data privileges

**Issue.** Test role app is elevated. Existing runtime grants cover the migration ledger and the epoch column. Production validation for JWT and service keys does not remove development database and object-store defaults. Current configuration is shared across processes.

- **A · Dedicated bootstrap, migration, runtime and backup access.** Use approved operator-controlled secret injection, per-service settings and minimal grants. Rehearse owner-sensitive SQL defaults, any additive corrections, negative privilege tests and key rotation. Better containment, with more provisioning and certificate/key coordination.
- **B · One locked-down operator identity for bootstrap and migrations, separate restricted runtime and backup identities.** Less setup for the pilot, but elevated maintenance remains concentrated. Require explicit break-glass controls, separation from the running applications and a second reviewer for use.

**Planning choice A.** Designate credential custodians and the backup-key recovery delegate. Use coordinated cutovers for single-value JWT and private service keys. Preserve old email decryption keys through the recovery window. Neither choice permits a superuser runtime, mutable ledger access or shared development credentials. **Delay cost.** The release cannot be safely bootstrapped, rotated or recovered.

### D4 · Internal access and session termination

**Issue.** Refresh revocation, stateless access-token validity, active sockets and offline grants have different lifetimes. Workspace revision checks protect content changes but do not by themselves implement global session termination.

- **A · Named internal access and explicit server-side termination.** Restrict ingress to the approved group. Define logout-current, logout-all and offboarding separately. Require rejection of new protected operations after confirmed termination and closure of affected connected sockets within a proposed 7 seconds, including without Redis hints. More session-state and cross-service test work. Approve the enforcement design before changing token or database contracts.
- **B · Time-bounded online sessions with forced reauthentication.** Simpler if operators accept a documented residual access window. A short access-token lifetime alone is insufficient. Established sockets also need a hard deadline. More reconnect load and delayed account cutoff make this less suitable for sensitive data.

**Planning choice A.** Neither option changes immediate document permission enforcement or the existing offline rule. Offline copies cannot receive a remote logout while disconnected. Grant expiry stays at the earlier of 15 minutes from authorization and token expiry, with cold launch locked. **Delay cost.** Offboarding, incident response and browser sign-out tests lack a pass condition.

### D5 · Joint recovery point and recovery time

**Issue.** A recent SQL pointer can refer to bytes absent from the last object backup. §16 specifies daily backups and continuous PostgreSQL WAL archiving. It does not prove a common recoverable instant.

- **A · Joint RPO ≤15 minutes and RTO ≤2 hours for total host loss.** Requires independent encrypted off-host copies, physical base backups plus continuous WAL, frequent object replication or incremental capture, reference checks and timed drills. Limits potential loss but requires bandwidth, storage and a responder. A full two-hour recovery could exceed the 43.2-minute monthly error budget.
- **B · Verified coordinated daily cut with RPO ≤24 hours and RTO ≤4 hours.** Lower operational cost and a simpler quiesced backup. Can lose a working day of acknowledged edits on host loss. Restrict to disposable, explicitly classified content if accepted.
- **C · Require restoration inside the monthly availability budget.** Strongest continuity requirement, with significantly higher cost. Needs additional capacity, ownership and a separate approved architecture review if the single-host design cannot meet it.

**Planning choice A** for the internal pilot, with an explicit business acknowledgement of the availability tradeoff. Use C if the monthly budget must survive host loss. Process restart must still preserve all acknowledged edits. **Delay cost.** No objective basis for backup frequency, storage sizing or a restore go/no-go decision.

### D6 · Audit, immutable history, retention and isolation

**Issue.** The architecture gives a default one-year audit horizon, 30 days for the core backup set and workspace-defined history. Restore replay consults audit metadata. Candidates, in-flight uploads and legacy records may have no simple current pointer. Isolated dirty rooms can indefinitely block graceful shutdown.

- **A · Conservative pilot.** Retain all pilot versions, recovery lineage and candidates through review, honor holds and the approved workspace policy, maintain at least the default audit horizon and 30-day backup chain. Inventory only. Have an operator freeze rollout and preserve blocked processes while investigating. Lowest accidental-loss risk, more capacity and privacy review required.
- **B · Shorter bounded workspace retention where policy permits.** Reduces storage and privacy exposure. Requires a proven reference graph across SQL, backup windows, audit replay, candidate epochs and holds plus separate authorization before any disposal. Mixed-workspace partitions complicate this option.

**Planning choice A.** Approve content classification, access to inventory, a storage budget and a review date before the first invitation. Decide whether per-publication actor attribution satisfies FR-13. If individual collaborative edits must be attributable, hold release pending design. No automatic deletion or new guarantee for forced termination follows from this decision. **Delay cost.** Audit lifecycle, disk alerts and safe response to an isolated writer remain undefined.

### D7 · What users can save and restore

**Issue.** Recovery flush and numbered checkpoints are separate. The architecture describes configurable interval versions. No recurring producer was found. The two restore UI paths have different confirmation behavior. Durable offline proof needs verification.

- **A · Pilot with automatic durable recovery, explicit checkpoints and session-end history.** Label these distinctly, require consistent restore confirmation and retry identity, and explicitly defer interval-created numbered history until beta. Clearer expectations and lower storage load, but fewer selectable historical points in long sessions. This deferral requires owner approval against §5.
- **B · Require interval checkpoints for alpha.** Closer to the full history design. Define active-edit semantics and cadence, for example 30 minutes. Adds storage, authorization, fencing, deduplication and audit work to P0.

**Planning choice A.** Both choices require a bounded active-save interval for recovery, proof that offline content is committed, and safe restore ordering. Where confirmation is missing show unavailable or the previous proven copy. No offline editing or weakening of distributed restore. **Delay cost.** History UX, load targets and storage sizing cannot be signed off.

### D8 · Invitation delivery and tester onboarding

**Issue.** Production configuration requires real SMTP. Verification and invitation delivery take different paths. Producer startup and ambiguous provider acceptance require a real rehearsal.

- **A · Controlled delivery to approved internal inboxes.** Provide sender, TLS settings, delivery monitoring and support contact. Proves verification, invitation, resend, revocation, queue recovery and user guidance. Requires credentials and coordinated testing.
- **B · Operator-assisted onboarding for a smaller rehearsal.** Allows testing core editing before user-facing email is ready. Does not validate production delivery or authorize bypassing email verification. Restrict to synthetic rehearsal until the real mail gate passes.

**Planning choice A.** Confirm allowed recipients, sender identity, acceptable retry behavior and manual reconciliation of ambiguous sends. Never claim inbox delivery solely from provider acceptance. **Delay cost.** No reliable first-user journey or end-to-end worker acceptance evidence.

### D9 · Monitoring, incident authority and evidence window

**Issue.** The internal pilot needs measurable availability, alert routing and authority to freeze writes or roll back. Existing health handlers and console output cannot provide that evidence alone.

- **A · Approved internal Prometheus/Grafana and restricted structured logs.** Use existing capacity where available, three dashboard views, an independent synthetic probe, seven-day rehearsal and named primary/backup responders. Local control and reproducibility, with setup and maintenance cost. Monitoring on the failed host alone cannot report its loss.
- **B · Already-approved hosted equivalent under §16.** Can reduce maintenance and provide independent reachability. Requires data residency, cost and redaction review. Do not export identifiers or content or introduce a provider without approval.

**Recommend A** where internal monitoring exists, otherwise assess B before provisioning. Require a named stop authority, alert delivery within five minutes and evidence retention long enough for the rolling 30-day objective. **Delay cost.** Availability evidence cannot start accruing and the release cannot meet the incident-response gate.

## A05 policy details approved 28 December 2026

The dedicated PostgreSQL session per refresh family, forced reauthentication for incompatible credentials, no protected admissions after committed termination and 7-second healthy idle cutoff remain approved. The following details affect persistent identity state.

- **Offboarding authority.** No disabled state exists in packages/database/src/types.ts. Owner selected an operator-controlled account disable flag, atomic session termination and denial of fresh login until re-enabled. Alternative is eligibility enforced at private ingress plus app-wide termination, requiring both controls before claiming offboarding. No new public admin endpoint.
- **Lifetime.** Owner selected matching packages/auth/src/tokens.ts rotateRefreshToken with rolling JWT_REFRESH_EXPIRY_DAYS after successful refresh. A hard family deadline from login would change existing renewal semantics. Keep JWT and offline expiry caps in either case.
- **Locking proposal.** Serialize account-wide session mutations on the user, then lock the family session and refresh row. Validate the session under a shared lock during protected admission. Keep document before workspace revision for publication. Check for inverse ordering with account changes and concurrent logout, refresh, ticket use and live dispatch in real transaction tests before acceptance.
