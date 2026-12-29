# Phase 3B · Real-user release checklist

28 December 2026 · **Deferred. No operational gate has passed.** These requirements apply before real users are invited. They do not block 3A or subsequent separately approved development.

Use the [roadmap](PHASE_3_IMPLEMENTATION_PLAN.md) §§3–9 and 13 as the detailed test specification and the [decision register](PHASE_3_DECISIONS_REQUIRED.md) for D1–D9. Record the release revision, build and image hashes, migration hashes, configuration fingerprint, environment, owner, date, measurements, exceptions and evidence links per gate. Requalify affected gates after changes. No secrets in the pack.

## B01 · Provision the release target

- [ ] Obtain deployment authorization. Verify 3A evidence against the actual candidate including later changes. Review a clean reproducible build, frozen dependency tree, signed-off version inventory and vulnerability assessment. Resolve critical and reachable high-severity issues.
- [ ] Provision the §16 VM, separate application containers, encrypted persistent stores and operator-only access. Verify resource headroom, disk and time synchronization. Limit the pilot to approved internal identities and content. Keep AI services outside core readiness.

## B02 · Activate production networking and TLS

- [ ] Provision DNS, trusted certificates, renewal and a restricted nginx or Caddy edge. Verify TLS 1.3, WSS upgrades, idle behavior, same-origin refresh, approved origins, forwarded-client identity and shared-network rate limits.
- [ ] Validate internal-only 3000/3001/3002 routing behind 443, stable private literal addressing and authenticated private TLS path for commands on 3003. Deny external access to internal commands, diagnostics, DB, Redis, MinIO and console. Test at the real network boundary.

## B03 · Verify identities and access controls

- [ ] Provision separate bootstrap, migration, runtime and backup identities. Rehearse migration, checksum checks, rollback and restore on a representative copy. Verify least privilege, audit append-only behavior, future partitions, default partition handling, retention and legal holds.
- [ ] Exercise independent key rotation and emergency termination. Recheck server-side session revocation, workspace and document rights, current ticket handling, stale session rejection and cross-tenant denial. Confirm R1–R3 outcomes and redaction through proxy and storage logs.

## B04 · Exercise the application lifecycle

- [ ] Cold-start core services without AI. Verify readiness, producer and worker initialization, dependency ordering, rolling overlap prevention, graceful drain and blocked-stop intervention. Rehearse matching build rollback.
- [ ] Run every roadmap §9 acceptance row through deployed HTTPS with synthetic users and two browser engines. Include loss of connectivity, wake, logout, downgrade, confirmation of committed snapshots, history, restore ordering and accessible failure messages.

## B05 · Qualify disaster recovery

- [ ] Activate independent encrypted off-host backups, daily SQL exports, compatible physical base backups, continuous production WAL archival, object replication or frequent incremental capture and verified joint manifests. Protect at least the §16 recovery window, versions, audit, legacy objects, candidates and escrowed keys. Inventory only. No automatic deletion.
- [ ] Perform a timed isolated full restore and failback using §7. Require joint data loss window ≤15 minutes and reopening ≤2 hours, 100% references verified, permissions intact and no duplicate external sends. Document incident start, last common recovery point, missing-object negative test, recurring drill owner and next date.

## B06 · Onboard production SMTP

- [ ] Provision restricted sender, transport security and approved internal inboxes. Prove verification, invitation, resend, revoke, retry, delayed sweep, ambiguous acceptance and recovery after worker restart. Confirm delivery independently of enqueue success. Review support guidance and token redaction.

## B07 · Deploy observability

- [ ] Deploy production Prometheus/Grafana and structured log collection under D9. Restrict dashboards. Verify independent synthetic reachability outside the host failure domain. Cover all §8 signals and thresholds including queue, pool, leases, lag, dirty rooms, backup freshness and revocation.
- [ ] Inject synthetic incidents for each critical alert class. Verify delivery within five minutes to the named responder and fallback, recovery notices and working runbooks.

## B08 · Qualify load, failures and extended soak

- [ ] On the production-like candidate use real tickets, representative networks and the §6 mix across workspaces, including 101 distinct editors on one document. Three measured runs and eight-hour soak. Require p95 under 150 ms per supported workload, convergence, bounded resources and zero lost acknowledged edits or unauthorized frames. Preserve counts and raw percentiles.
- [ ] Run the complete §6 single-process failure matrix in isolation, including restart during PUT, Redis, PostgreSQL and MinIO loss, silent link failure, interrupted saves, revocation, active restore, proxy loss and real shutdown signals. Verify recovery bounds, client state and audit evidence.

## B09 · Rehearse availability

- [ ] Seven consecutive days on the release candidate with independent minute probes and ≥99.9% successful minutes including maintenance and missing samples. Investigate every gap. Continue measuring against the rolling 30-day 99.9% objective. A week cannot establish monthly compliance.
- [ ] Record owner acceptance of the single-host risk and the potential gap between a two-hour recovery and 43.2 minutes of monthly downtime. Hold launch if that exposure is unacceptable.

## B10 · Enforce topology and retain distributed qualification

- [ ] **Mandatory initial release gate.** Prove exactly one collaboration process, both cluster variables omitted, no overlapping replacement and no distributed command routing. Attach evidence of disabled mode.
- [ ] **Deferred conditional gate before any distributed activation.** Obtain separate owner approval and qualify multiple hosts with consistent static membership, authenticated private TLS, drift rejection, changed membership, peer loss, owner death during upload and response, remote-only drain, restore barriers, epoch isolation, cross-node revocation, awareness, short and long Redis outages and candidate reconciliation. Pass all §6 distributed scenarios and 24-hour soak. Record rollback to a single drained writer. Leave this item open for single-process release and document exclusion. No local pass substitutes for this evidence.

## B11 · Staff and authorize release

- [ ] Assign named release, security, QA, data, operations and support leads, on-call backup, incident commander, stop authority, coverage and escalation schedule. Rehearse user communication, incident containment and rollback under §13.
- [ ] Review all required gates on one candidate. Record evidence for single-process exclusion of the conditional B10 item or require completed distributed approval and qualification. Obtain dated operations, security, QA and owner sign-off before any invitation.
- [ ] After separate pilot authorization, start with two testers. Review 48 hours of evidence before expanding to the named cohort of approximately ten. Freeze expansion on any P0 regression.

## Evidence register

| Gate | Owner | Candidate and evidence | Disposition |
|---|---|---|---|
| B01 | Unassigned | Pending | Open |
| B02 | Unassigned | Pending | Open |
| B03 | Unassigned | Pending | Open |
| B04 | Unassigned | Pending | Open |
| B05 | Unassigned | Pending | Open |
| B06 | Unassigned | Pending | Open |
| B07 | Unassigned | Pending | Open |
| B08 | Unassigned | Pending | Open |
| B09 | Unassigned | Pending | Open |
| B10 | Unassigned | Pending | Open |
| B11 | Unassigned | Pending | Open |
