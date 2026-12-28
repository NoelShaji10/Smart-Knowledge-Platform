# Phase 3 · Decisions required from the owner

14 December 2026 · Pending review · [Implementation plan](PHASE_3_IMPLEMENTATION_PLAN.md)

**Recommended disposition: hold real-user access until the P0 gates pass.** These are proposals for the first internal cohort. No approval, infrastructure change or implementation is implied. The Phase 2 permission model, single-use tickets, account-scoped offline read-only grants, W5 restore ordering and W2 limits on forced termination remain fixed.

The owner can record a choice, responsible person, date, constraints and evidence link beside each ID. A named delegate should own the operational steps. Recommendations assume an internal-only, single-region release and no AI processing.

| Decision | Recommended choice | Needed before | Accountable role to assign |
|---|---|---|---|
| D1 Scope and availability | A · One VM and one writer, capped pilot | A, I, K | Release owner |
| D2 Ingress and private addressing | A · Internal TLS edge, stable private addressing | C, K | Infrastructure operator |
| D3 Secrets and database authority | A · Separate provisioning and runtime identities | B, C, F | Security and database owners |
| D4 Session policy | A · Explicit server-side cutoff and cohort controls | D, J | Security owner |
| D5 Recovery objectives | A · 15 min joint RPO, 2 h recovery objective | G, I | Data owner |
| D6 Retention and incident handling | A · Protect all recovery lineage, inventory only | B, G, M | Data and privacy owners |
| D7 Editor release contract | A · Explicit and session-end versions, durable offline proof | E, J | Product owner |
| D8 Onboarding and delivery | A · Controlled real SMTP and named testers | F, J | Operations owner |
| D9 Monitoring and release authority | A · Instrumented rehearsal, named responders | H, I, J | Release and operations owners |

## D1 · Cohort, topology and availability

**Issue.** Architecture §16 specifies one VM with 8 CPU and 32 GB RAM for roughly ten users and 100 documents. A single host can fail. The PRD targets 100+ simultaneous editors and 99.9% uptime. Historical localhost tests cannot establish either deployed target.

- **A · Single collaboration process on the §16 VM.** Smallest operational surface and no distributed command dependency. A process restart interrupts all editors and the VM remains a single failure domain. Begin with two testers and cap expansion at ten named users. Keep both cluster variables unset and prevent overlap during updates.
- **B · Multiple collaboration processes with fixed membership.** Exercises owner replacement and cross-node propagation earlier. Requires K before launch, matched membership, private TLS, simultaneous cutover and fault rehearsal. Multiple processes on one VM do not survive host loss. A second host or other departure from §16 alpha topology needs explicit architecture approval.

**Recommend A.** Treat 99.9% as a measured rolling objective. Require the 101-editor qualification even for the smaller cohort. If availability is contractual from day one, delay launch until an approved failure-domain design and sufficient observation establish it. **Delay cost.** Packaging, sizing, load evidence and the release-blocking status of K remain unsettled.

## D2 · Ingress, service placement and TLS

**Issue.** The collaboration server accepts literal private bind addresses. The internal client rejects ordinary Compose DNS names. Loopback inside a separate API container cannot reach the collaboration container. The current Node listeners use HTTP.

- **A · Separate containers on a restricted Compose network.** Choose an approved nginx or Caddy edge, one internal browser origin and stable private IPs. Provide a private TLS endpoint with trusted IP certificate identity and a restricted local hop to the listener. Only API and approved peers may reach commands. This isolates lifecycle and limits ingress but requires address management, certificate automation and explicit hop-by-hop verification against §14.
- **B · Colocate API and collaboration in a shared network namespace.** Allows a loopback command path and less address management. Couples port space and restart behavior and weakens separation. Document any local cleartext exception to the TLS requirement before use.

**Recommend A.** Assign internal DNS, certificate renewal, private network firewall and log ownership. Resolve the TLS boundary for every hop before deployment. Do not relax private-origin validation or publish port 3003. **Delay cost.** Cannot verify secure cookies, WSS, proxy rate limits, private commands or the final browser build.

## D3 · Credential custody and data privileges

**Issue.** Test role app is elevated. Existing runtime grants cover the migration ledger and the epoch column. Production validation for JWT and service keys does not remove development database and object-store defaults. Current configuration is shared across processes.

- **A · Dedicated bootstrap, migration, runtime and backup access.** Use approved operator-controlled secret injection, per-service settings and minimal grants. Rehearse owner-sensitive SQL defaults, any additive corrections, negative privilege tests and key rotation. Better containment, with more provisioning and certificate/key coordination.
- **B · One locked-down operator identity for bootstrap and migrations, separate restricted runtime and backup identities.** Less setup for the pilot, but elevated maintenance remains concentrated. Require explicit break-glass controls, separation from the running applications and a second reviewer for use.

**Recommend A.** Designate credential custodians and the backup-key recovery delegate. Use coordinated cutovers for single-value JWT and private service keys. Preserve old email decryption keys through the recovery window. Neither choice permits a superuser runtime, mutable ledger access or shared development credentials. **Delay cost.** The release cannot be safely bootstrapped, rotated or recovered.

## D4 · Internal access and session termination

**Issue.** Refresh revocation, stateless access-token validity, active sockets and offline grants have different lifetimes. Workspace revision checks protect content changes but do not by themselves implement global session termination.

- **A · Named internal access and explicit server-side termination.** Restrict ingress to the approved group. Define logout-current, logout-all and offboarding separately. Require rejection of new protected operations after confirmed termination and closure of affected connected sockets within a proposed 7 seconds, including without Redis hints. More session-state and cross-service test work. Approve the enforcement design before changing token or database contracts.
- **B · Time-bounded online sessions with forced reauthentication.** Simpler if operators accept a documented residual access window. A short access-token lifetime alone is insufficient. Established sockets also need a hard deadline. More reconnect load and delayed account cutoff make this less suitable for sensitive data.

**Recommend A.** Neither option changes immediate document permission enforcement or the existing offline rule. Offline copies cannot receive a remote logout while disconnected. Grant expiry stays at the earlier of 15 minutes from authorization and token expiry, with cold launch locked. **Delay cost.** Offboarding, incident response and browser sign-out tests lack a pass condition.

## D5 · Joint recovery point and recovery time

**Issue.** A recent SQL pointer can refer to bytes absent from the last object backup. §16 specifies daily backups and continuous PostgreSQL WAL archiving. It does not prove a common recoverable instant.

- **A · Joint RPO ≤15 minutes and RTO ≤2 hours for total host loss.** Requires independent encrypted off-host copies, physical base backups plus continuous WAL, frequent object replication or incremental capture, reference checks and timed drills. Limits potential loss but requires bandwidth, storage and a responder. A full two-hour recovery could exceed the 43.2-minute monthly error budget.
- **B · Verified coordinated daily cut with RPO ≤24 hours and RTO ≤4 hours.** Lower operational cost and a simpler quiesced backup. Can lose a working day of acknowledged edits on host loss. Restrict to disposable, explicitly classified content if accepted.
- **C · Require restoration inside the monthly availability budget.** Strongest continuity requirement, with significantly higher cost. Needs additional capacity, ownership and a separate approved architecture review if the single-host design cannot meet it.

**Recommend A** for the internal pilot, with an explicit business acknowledgement of the availability tradeoff. Use C if the monthly budget must survive host loss. Process restart must still preserve all acknowledged edits. **Delay cost.** No objective basis for backup frequency, storage sizing or a restore go/no-go decision.

## D6 · Audit, immutable history, retention and isolation

**Issue.** The architecture gives a default one-year audit horizon, 30 days for the core backup set and workspace-defined history. Restore replay consults audit metadata. Candidates, in-flight uploads and legacy records may have no simple current pointer. Isolated dirty rooms can indefinitely block graceful shutdown.

- **A · Conservative pilot.** Retain all pilot versions, recovery lineage and candidates through review, honor holds and the approved workspace policy, maintain at least the default audit horizon and 30-day backup chain. Inventory only. Have an operator freeze rollout and preserve blocked processes while investigating. Lowest accidental-loss risk, more capacity and privacy review required.
- **B · Shorter bounded workspace retention where policy permits.** Reduces storage and privacy exposure. Requires a proven reference graph across SQL, backup windows, audit replay, candidate epochs and holds plus separate authorization before any disposal. Mixed-workspace partitions complicate this option.

**Recommend A.** Approve content classification, access to inventory, a storage budget and a review date before the first invitation. Decide whether per-publication actor attribution satisfies FR-13. If individual collaborative edits must be attributable, hold release pending design. No automatic deletion or new guarantee for forced termination follows from this decision. **Delay cost.** Audit lifecycle, disk alerts and safe response to an isolated writer remain undefined.

## D7 · What users can save and restore

**Issue.** Recovery flush and numbered checkpoints are separate. The architecture describes configurable interval versions. No recurring producer was found. The two restore UI paths have different confirmation behavior. Durable offline proof needs verification.

- **A · Pilot with automatic durable recovery, explicit checkpoints and session-end history.** Label these distinctly, require consistent restore confirmation and retry identity, and explicitly defer interval-created numbered history until beta. Clearer expectations and lower storage load, but fewer selectable historical points in long sessions. This deferral requires owner approval against §5.
- **B · Require interval checkpoints for alpha.** Closer to the full history design. Define active-edit semantics and cadence, for example 30 minutes. Adds storage, authorization, fencing, deduplication and audit work to P0.

**Recommend A.** Both choices require a bounded active-save interval for recovery, proof that offline content is committed, and safe restore ordering. Where confirmation is missing show unavailable or the previous proven copy. No offline editing or weakening of distributed restore. **Delay cost.** History UX, load targets and storage sizing cannot be signed off.

## D8 · Invitation delivery and tester onboarding

**Issue.** Production configuration requires real SMTP. Verification and invitation delivery take different paths. Producer startup and ambiguous provider acceptance require a real rehearsal.

- **A · Controlled delivery to approved internal inboxes.** Provide sender, TLS settings, delivery monitoring and support contact. Proves verification, invitation, resend, revocation, queue recovery and user guidance. Requires credentials and coordinated testing.
- **B · Operator-assisted onboarding for a smaller rehearsal.** Allows testing core editing before user-facing email is ready. Does not validate production delivery or authorize bypassing email verification. Restrict to synthetic rehearsal until the real mail gate passes.

**Recommend A.** Confirm allowed recipients, sender identity, acceptable retry behavior and manual reconciliation of ambiguous sends. Never claim inbox delivery solely from provider acceptance. **Delay cost.** No reliable first-user journey or end-to-end worker acceptance evidence.

## D9 · Monitoring, incident authority and evidence window

**Issue.** The internal pilot needs measurable availability, alert routing and authority to freeze writes or roll back. Existing health handlers and console output cannot provide that evidence alone.

- **A · Approved internal Prometheus/Grafana and restricted structured logs.** Use existing capacity where available, three dashboard views, an independent synthetic probe, seven-day rehearsal and named primary/backup responders. Local control and reproducibility, with setup and maintenance cost. Monitoring on the failed host alone cannot report its loss.
- **B · Already-approved hosted equivalent under §16.** Can reduce maintenance and provide independent reachability. Requires data residency, cost and redaction review. Do not export identifiers or content or introduce a provider without approval.

**Recommend A** where internal monitoring exists, otherwise assess B before provisioning. Require a named stop authority, alert delivery within five minutes and evidence retention long enough for the rolling 30-day objective. **Delay cost.** Availability evidence cannot start accruing and the release cannot meet the incident-response gate.

## Approval record

| ID | Choice or amendment | Responsible person | Date and evidence |
|---|---|---|---|
| D1 | Pending | — | — |
| D2 | Pending | — | — |
| D3 | Pending | — | — |
| D4 | Pending | — | — |
| D5 | Pending | — | — |
| D6 | Pending | — | — |
| D7 | Pending | — | — |
| D8 | Pending | — | — |
| D9 | Pending | — | — |

Approving a planning option does not certify readiness. The release checklist in the implementation plan requires independent evidence after implementation.
