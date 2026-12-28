# Phase 2 decisions

Owner approved read-only offline access without merging, the plan's content matrix (including owner precedence and admin restrictions), and the W1 immutable object and independent recovery pointer design in proposed migration 0016.

Approved 13 December 2026 — the owner confirmed the independent recovery generation for index.document. See docs/ARCHITECTURE.md §§5–6. Preserve all five worker keys.

Use the independent committed recovery generation as the numeric version on existing index.document sends. Start above the legacy history high-water mark per document to avoid reusing legacy job identities. Compare stale jobs to that generation. Keep snapshot_version and version_number for public history.

The previous executeRecoverySnapshotPersistence and executeSessionEndCheckpoint paths now share publishSnapshot and enqueueIndex in apps/collab-server/src/snapshot-service.ts with createDocumentCheckpoint and restoreDocument in apps/collab-server/src/room-manager.ts. The web editor still watches history in apps/web/src/components/editor/DocumentEditor.tsx (lastSnapshotVersionRef). The worker in apps/workers/src/handlers/index-document.ts (handleIndexDocument) retains documentId and version as the key. Ingestion remains stubbed.

Implementation choices within W1

- Reuse snapshot_key for the committed reference. A null recovery_generation selects legacy behavior. Store the digest in the immutable object key. Do not automatically delete orphan uploads.
- Support an optional UUID Idempotency-Key on version POSTs. A replay returns the original version without applying it again. A request without this header remains a new operation. The room service also accepts a session-end operation ID for W2 retries.
- Preserve existing manual REST checkpoints for unformatted plaintext. A conflicting manual room-less edit cannot flatten rich text. This does not settle the later live-session requirement or authorize any offline writes.
- In-process restore publishes the staged Yjs state. If another local edit arrives during storage I/O, withhold the saved status until the combined state commits. Distributed ordering remains undecided.

## W2 approved 13 December 2026

Owner approved Option A. Graceful shutdown waits for persistence and exposes a blocked drain. No new durable handoff. An external forced termination can lose memory-only edits.

Implementation choices within W2

- The session-end transaction already writes the recovery pointer and history. Retry that one operation with a stable UUID for the same room revision. A read-only visit with no document updates needs no new checkpoint.
- One retry timer per room starts at 250 ms and doubles to 30 s, with 75–100% jitter. First-pass admission limits are 85% of the V8 heap limit or 128 blocked and isolated rooms combined. They are engineering defaults pending load testing. Never discard dirty state to meet these limits.
- The provider requests persistence protocol 1 on the ticketed socket. A commit reports the accepted client revision and recovery generation. An old server's room sequence alone cannot acknowledge a local edit. Upgrade servers before clients.
- Isolated dirty state remains in memory outside the authoritative room map. Drain stays blocked if an isolated generation cannot be reconciled safely. Automatic cross-generation reconciliation is outside W2. No offline editing or distributed restore behavior was authorized.

## W4a approved 13 December 2026

The plan gates production configuration on private endpoint placement and secret responsibility. Owner approved Option A — separate private listener for internal operations. Use loopback when colocated and an explicit private service address for separate hosts or containers. Keep the public listener free of internal handlers. Production deployment operators provision and rotate the two independent secrets, each generated from at least 32 random bytes. Use existing deployment controls for private routing and TLS. Private loopback defaults to 3003 because the API uses 3002. Use literal private IP origins to avoid ambiguous DNS routing. Operators provide hex or standard base64 material. The API refuses redirects.

Further decisions remain at the gates listed in PHASE_2_IMPLEMENTATION_PLAN.md. No forced-kill guarantee, management expansion, outage policy, offline lifetime or distributed restore policy has been inferred.

## W6a approved 13 December 2026

Architecture §9 allows editors to manage permissions on their own documents. The current getEffectiveDocumentRole in apps/api-server/src/lib/document-permission-service.ts limits management to owners and admins. The title/body PATCH in apps/api-server/src/routes/documents.ts has no live connection proof. The approved content matrix and offline read-only rule remain fixed.

- Approved Option A management policy. Allow a workspace editor to manage permissions only on a document they created and can still edit. Prevent self-escalation and changes to owner/admin access by editors. Allow move for editable workspace editors, reserve archive for owners and admins with edit access. Give restricted admins no document management path while preserving workspace administration. Only the owner may recover a restricted admin's access. Alternatives include limiting permission changes to owners and unrestricted admins, or allowing restricted admins content-free permission metadata access without self-recovery.
- Approved Option A live proof. Preserve REST for title/body callers, require an opaque handle issued after WebSocket synchronization and validate the current live session, user, workspace, document and edit authority at mutation time. Fail closed on disconnect, revocation or verification failure. Existing clients must obtain and send the handle. Alternatively retire those REST writes and route edits through the synchronized socket. Never reuse an upgrade ticket.

Owner approved both A options. The alternatives above were not selected.

### W6a implementation constraints

Use the existing collaboration process to verify a synchronized socket and handle title/body PATCH commands. No database session table, reusable upgrade ticket or client-side authorization decision. The handle is memory-only. Active editing in a different process fails closed until W5 routing. REST plaintext writes use the W1 snapshot publication contract for the active room. Reject unsafe replacement of structured content with HTTP 409. Title-only edits run in a user-scoped transaction. The private request limit is 64 KiB including metadata.

Migration 0017 is immutable after local application. Unarchive and root promotion run in separate statements of one existing transaction so archived rows cannot be moved by mixing a parent change with an archive transition. The helper evaluates a bound user even inside a trusted snapshot transaction. Existing trust in application-managed database session settings remains a prerequisite. These policies do not isolate arbitrary SQL executed with the service account's credentials.

## W4b private operation authority

Apply W6a documentAccess to the authenticated service's actor, workspace and document for both version commands. Require workspaceId even on restore. The service-only flush command takes no body and can only persist admitted room state. It cannot submit edits or select a version. Keep maintenance and final disconnect persistence separate from user commands.

Recheck after acquiring the lease before changing any SQL fence. Check again before object staging, on replay and in publication. Revocation after staging may leave unreferenced immutable objects under the W1 retention rule. W3a still requires the owner decision about commit ordering versus availability.

## W6b · Transaction and privilege boundaries

The mutation service owns the audit insert. Reuse the caller's Kysely transaction without promoting it. Keep system-context registration, login and logout in packages/auth, outside HTTP route handlers. Log account transitions with a null workspace. Record role loss or deletion before authority disappears within the same transaction. Invitation and verification requests describe committed state, not delivery. See docs/ARCHITECTURE.md §11.

Only the collaboration publisher emits version events. Retry clients must reuse the operation key. Recovery-only events identify the last known writer or a null maintenance actor. Redis ticket creation and PostgreSQL cannot commit together. Reuse the partitioned event key across three attempts, withhold the ticket on failure and try to delete it. Expiry limits exposure if Redis deletion fails.

0018 removes the creating role's blanket DML defaults on future public tables because PostgreSQL cannot limit default grants to non-partitions. Explicitly grant each new application table's required privileges. Existing unrelated tables and sequences retain their grants. Verify partition privileges again for a different creating role.

## W3a · Option A approved 14 December 2026

Architecture §12 previously allowed established editing during PostgreSQL outages. The plan requires immediate revocation at permission commit, which a disconnected process cannot prove using Redis notifications or cached authority.

- A (recommended) — order small batches of edits, sync, presence and protected sends against a durable workspace revision using short PostgreSQL locks. Use Redis to accelerate invalidation. On uncertainty discard unsent frames and close affected connections. Require fresh tickets on revision mismatch. This sacrifices availability and can reconnect unaffected peers. Measure latency at 100+ peers.
- B — keep established sessions on their last permissions during outages. This accepts a stale-access interval and requires explicitly relaxing the immediate revocation requirement.

Option A includes 0019 and supersedes the §12 outage rule for live collaboration.

Use one private synchronization row per workspace. A shared lock confirms the revision under which PostgreSQL evaluated access at admission. Extend the revision triggers if the document read or edit predicate ever gains new inputs. Only the disconnect finalizer can save to recovery without history after archive. User-command checkpoints remain denied. Tests retain the 150 ms p95 threshold even after a high-latency run.

## W3b · Option A approved 14 December 2026

Read-only access is settled. Proposed A allows confirmed cached content in the currently authenticated session for at most 15 minutes from the last successful online document read authorization, capped by access-token expiry. Offline refresh or reopening the app starts locked. B would allow cold launch within that same window only with a locally verifiable, account-bound identity and document grant. Offline copies cannot learn of remote revocation until revalidation or expiry. Owner approved A. No offline writing or merge.

W3b implementation choices. Keep editing credentials, read deadlines and session authorization in memory. Never derive permission from a database name or IndexedDB contents. Refresh active document authorization every ten minutes while online and after reconnect. Preserve a read-only detached view only while authorized. A live edit handle is required for all PATCH clients. The role downgrade path discards pending edits and reports interrupted saves. See docs/ARCHITECTURE.md §5.

## W5 · Option A approved 14 December 2026 for restore ordering and unavailable owners

A (recommended) — appoint one fenced persistence and command owner. Pause writes for restore, reconcile same-epoch changes accepted by servers and persist any outstanding accepted work before replacing the head. Reject or defer the restore if the owner or an active replica cannot safely establish ordering. Pause owner-dependent operations while ownership or ordering is uncertain. After restore, require a fresh client session, reject all old-epoch traffic and warn about unconfirmed changes. Disconnected client-only edits are never uploaded. Retain isolated recovery candidates separately.

B — allow a verified owner to restore during replica partition using the last confirmed state. Quarantine late edits from prior epochs without merging. This favors availability but can omit work accepted on an unreachable replica. Neither policy permits an unfenced writer.

W5 implementation choices. Both COLLAB_INSTANCE_ID and the private COLLAB_PEERS JSON map are opt-in. The static membership must agree on every instance. Require a response from every configured node when ordering a restore. If another node might hold admitted work, a timeout cannot establish inactivity. Reuse the W4a private listener, internal key and literal private origins. The Redis owner lease identifies a process incarnation. The W1 short lock and PostgreSQL row fence remain the publication boundary. Same-epoch recovery candidates use existing Yjs bytes at isolated paths. Keep older epochs separate. A forced kill can still lose work prior to a durable save. No production activation, infrastructure provisioning or retention automation.
