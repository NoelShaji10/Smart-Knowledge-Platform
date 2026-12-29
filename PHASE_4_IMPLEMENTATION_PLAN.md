# Phase 4 · Knowledge ingestion, search and embeddings

29 December 2026 · Proposed for owner review · Planning only

**Outcome.** A member can find saved native documents by words or meaning within the active workspace, open an authorized result and see when semantic indexing is delayed. Revocation takes effect through PostgreSQL even if the vector index is stale. Editing and full-text search continue during optional-service outages.

[Decisions requiring review](PHASE_4_DECISIONS_REQUIRED.md) · [Progress](PHASE_4_PROGRESS.md) · [Handoff](PHASE_4_HANDOFF.md) · [Approved Phase 3A baseline](PHASE_3A_FINAL_REPORT.md)

## 1. Scope and authority

Follow [AGENTS.md](AGENTS.md), [PRD.md](PRD.md) §§3, 6–11 and [architecture v1.1](docs/ARCHITECTURE.md) §§2–8, 11–16 and Appendices A–B. Preserve [Phase 2 decisions](PHASE_2_DECISIONS.md) and [Phase 3 decisions](PHASE_3_DECISIONS_REQUIRED.md). This proposal combines the ingestion and search outcomes listed separately in the [initial audit](docs/INITIAL_CODEBASE_AUDIT.md). It does not reopen collaboration architecture.

| Requirement | Phase 4 outcome | Proof |
|---|---|---|
| FR-5 · Automatic full-text and semantic indexing | Active native documents become searchable after create, saves, rename, version restoration and unarchive. Include existing and legacy documents. | K02–K07, K10. Query the actual API for newly edited content in each search branch. |
| FR-6 · Permission-aware search | Both branches enforce current workspace, active session and effective read access. No denied metadata, highlights, counts or links. | K02, K07–K10. Real-role tests and two workspaces with overlapping vocabulary. |
| FR-11 · Retrieval boundary | Enforce both vector filters and final SQL authority. Establish a tested candidate verification boundary for future RAG. | K04, K08, K10. No generation calls. Future RAG must independently verify actual model input. |
| FR-12 and FR-13 · Existing access and audit | Preserve owner precedence, overrides, session termination and audit history. Account for embedding work under the approved audit policy. | K03, K06–K08. Compare worker ACLs to user-scoped SQL decisions. |
| PRD §§7–9, 11 | Under 5 s edit-to-search for each path, under 150 ms p95 collaboration propagation, 100+ editors, optional-service isolation, indexing indicator and bounded cost evidence. | K09–K10. Report local measurements and gaps separately from release qualification. |

**Out of scope.** External imports and connectors, AI answers, prompt assembly, citations, suggestions, auto-apply, comments, billing, SSO, offline search caches, numbered interval versions and automatic snapshot compaction. The audit associated compaction with ingestion, but replacing authoritative recovery bytes is separate from deriving search data. Keep that stub outside the acceptance claim. No production resources, real-user onboarding or distributed activation. [Phase 3B](PHASE_3B_RELEASE_CHECKLIST.md) remains mandatory before real users. The collaboration-only alpha must still run without semantic services.

## 2. Verified starting point

The 410-path Phase 3A fingerprint matched before this plan. HEAD alone omits the approved working changes. The last recorded checks were 1,076 full tests, 36 security tests, 24 uncached typecheck tasks and 23 migration filenames. These are historical figures. This planning pass inspected source and Git state only.

| Existing path and symbol | Observed behavior and consequence |
|---|---|
| packages/database/migrations/0001_initial_schema.sql, packages/database/src/types.ts · DocumentsTable | PostgreSQL already generates content_tsv with English title weight A, body B and GIN idx_documents_fts. Reuse this projection. A second worker write to documents could overwrite newer edits. |
| apps/collab-server/src/snapshot-service.ts · extractSearchableText, publishSnapshot, enqueueIndex | Publication writes content_text and recovery_generation. A subsequent asynchronous send can fail or return no job. A successful save alone cannot prove semantic indexing. Check rich-text extraction before selecting chunk input. |
| apps/collab-server/src/live-edit.ts · applyLiveEdit and apps/api-server/src/lib/document-service.ts · createDocument, archiveDocument, restoreDocument | Title-only writes, initial content and archive transitions can bypass snapshot publication. Archive restoration and numbered version restoration are distinct operations. |
| apps/workers/src/main.ts · startWorkers and handlers/{index-document,embed-document,permissions-sync}.ts | Index and permission handlers are registered stubs. isCurrentIndexVersion compares the committed generation with a legacy fallback. The embedding handler is stubbed and lacks a subscription. |
| packages/jobs/src/{boss,idempotency,queues}.ts | pg-boss startup and queue constants exist. executeIdempotentJob uses a process-local Set. It cannot prove concurrent exclusion, restart durability or correctness after a repeated grant. |
| packages/vector-store/src/{client,setup-collections,index}.ts | document_chunks uses 1536-dimensional cosine vectors. setupQdrantCollections creates filter indexes only for a new collection. The raw client is exported. No enforced search adapter was found. |
| packages/ai-gateway/src/client.ts · AIGatewayClient.createEmbedding and config/litellm_config.yaml | Single-input fetch assumes a valid first vector. The alias maps to a hosted model. Neither a live model nor a compatible running collection was verified. docker-compose.yml uses floating optional image tags. |
| packages/database/src/{document-access,session,scoped-db}.ts and migrations 0017, 0019, 0023 | documentAccess resolves effective rights under the bound user. lockAccessRevision protects membership, override and archive changes. lockActiveSession enforces the session cutoff. Archived rows can still be readable. Search needs its own active-document predicate. |
| apps/api-server/src/app.ts · createApiApp and apps/web/src/components/layout/Topbar.tsx · Topbar | No search router mounted. The top bar displays a placeholder. The workspace dashboard's filteredDocuments in apps/web/src/app/(app)/workspaces/[workspaceId]/page.tsx filters loaded data locally. |
| tests/security/invariant-1-qdrant-filter.test.ts and invariant-6-permission-revocation.test.ts | A hand-built filter and an in-memory Map pass without exercising the real query path. packages/vector-store/src/vector.test.ts tests constants. packages/ai-gateway/src/ai-gateway.test.ts tests construction. |

## 3. Proposed data flow

The dashed recovery path depends on D4.2. No model or vector I/O belongs in a collaboration frame handler, save transaction or permission mutation.

```mermaid
flowchart TD
  C[Committed native document or ACL change] --> P[(PostgreSQL documents and effective rights)]
  P --> F[Generated full-text index]
  C --> J[pg-boss after commit]
  P -. Pending state and bounded repair .-> J
  J --> I[index.document]
  I --> E[embed.document for dirty chunks]
  E --> L[LiteLLM embedding alias]
  L --> V[(Qdrant document_chunks)]
  J --> A[permissions.sync]
  A --> V
  U[Workspace search] --> S[API session and membership check]
  S --> F
  S --> Q[Query embedding via LiteLLM]
  Q --> B[Both Qdrant filters required]
  B --> V
  V --> D[Candidate IDs and scores]
  D --> R[Final scoped SQL verification and current metadata]
  F --> R
  R --> M[Merge by document and return authorized results]
```

### Content and delivery contracts

1. **Authority.** Use committed title and body from the matching PostgreSQL row. Verify extraction against known Yjs snapshots, deletion, formatting, lists, links, Unicode and legacy plaintext. A null recovery_generation selects snapshot_version, including zero. Never substitute a numbered history row for current content. A missing or ambiguous declared object requires investigation under the existing reader rules. Workers never mutate Yjs history, ACLs or restore epochs.
2. **Desired state.** Under D4.2 record the latest source identity atomically with successful SQL changes. Include scope, generation, title digest, archive/removal state, ACL freshness and approved embedding configuration. Coalesce repeated changes. Keep data minimal and inaccessible through ordinary user DML. Do not persist plaintext in the progress record. A short, bounded reconciliation pass retries missing, expired or superseded work through the existing queues. No transitive wait on the queue from the save acknowledgement.
3. **At-least-once delivery.** Follow architecture §6 and Appendix B. Logical keys are index.document = document_id + version, embed.document = document_id + chunk_index + content_hash, permissions.sync = document_id + sorted(user_ids) + action. Keep the exact existing camelCase transport mapping under test. Retry with exponential backoff, three retries for indexing and five each for embedding and permission sync. Verify actual pg-boss settings, bounded expiry, terminal visibility and deliberate replay. A singleton conflict or a null send is never proof of completion.
4. **Convergence.** Use current-state reads, deterministic writes and conditional completion. Serialize competing changes for the same derived document using the approved PostgreSQL and pg-boss primitives. Never hold SQL locks across remote I/O. Check current state before external work, before publishing results and after completion. An obsolete job cannot clear a newer pending change. A late remote write may still arrive after a timeout. Reject stale hits against SQL and reconcile actual point state, including drift after a recorded success. Test A → B → A, simultaneous workers, retries after process death and old requests finishing last.
5. **Vector content.** Scope writes by verified workspace and document. Follow §4 payload fields and §6 deterministic IDs. Hash exact canonical UTF-8 chunk input. An unchanged hash permits a vector reuse only in the same embedding space. Refresh metadata even on reuse. Remove stale zero-based indexes at or above the new count, including all on an empty body. Never delete another scope's points, retained recovery objects or an existing collection. No unfiltered vector searches, including diagnostics and fixtures. Maintenance uses known deterministic IDs and scoped writes, separate from the user search interface.

### Search contract for review

- Proposed `GET /api/v1/search?workspaceId=<uuid>&q=<text>&limit=<integer>` follows Appendix A. Authenticate, bind RLS, validate a single scalar workspace, enforce membership and rate limits before expensive work. Reject unknown identity overrides, duplicate parameters, blank input, oversized text and invalid limits. Proposed maximum 256 Unicode characters and 50 results. No cross-workspace default.
- Use parameterized English full-text matching and ts_rank on active, readable documents. Query embedding and filtered vector search run within a bounded independent deadline. Every vector search must require workspace_id equal to the verified workspace **and** permitted_user_ids containing the authenticated user in filter.must. Callers cannot replace or weaken either condition. Retrieve only identifiers, scores and validity markers needed for verification.
- After external work, use a fresh scoped SQL transaction. Lock the active session and access revision, verify membership, resolve documentAccess in a batch and re-read current active rows for both branches. Reject unverifiable scope, obsolete generation, changed chunk contents and incompatible model data. Re-evaluate lexical matches and snippets from current SQL. Test the final authorization ordering against concurrent logout, disable, downgrade, archive and restore. Do not rely on cached JWT roles, async payload sync or a preflight check alone.
- Keep the best valid semantic hit per document. Proposed initial rank score is the sum of 1 / (60 + rank) across present branches, using one-based ranks. Tie-break by document ID. Bound branch overfetch and apply the public limit after verification. Never return rejected counts. Evaluate ordering against labeled examples before settling weights.
- Return items with document ID, current title, plain-text excerpt, match source and scoped indexing state. Include an explicit overall search mode and semantic availability. Return an empty list only for a successful search with no authorized matches. Use the existing error envelope for 400, 401, 403, 429 and 503. A provider failure allows verified full-text results. Failed authorization storage cannot fall back to cached hits. Use private no-store responses and exclude queries from telemetry.

## 4. Sequential implementation

The sequence starts only after implementation authorization. Complete each row and its gates before continuing automatically. Each row depends on the preceding verified checkpoint. Named decisions apply before changing their contracts. Where a row has no migration, preserve the current SQL. All new paths below are proposals.

### K01 · Reproduce the baseline and missing capabilities

- **Inputs.** Approved Phase 3A tree, scripts/release-manifest.cjs, scripts/health-check.sh, docker-compose.yml, .github/workflows/ci.yml and the test paths in §2.
- **Work and tests.** Compare HEAD and working-tree fingerprints. Verify the isolated database, runtime role, 23 migration IDs, Redis DB 1 and both buckets. Reproduce missing search route, absent embedding consumer, unconfirmed enqueue, restart loss of process-local deduplication and stale permission payload against controlled fixtures. Record the exact failing assertion before each correction. Separate unavailable optional infrastructure from application failures.
- **Acceptance.** Green inherited baseline or fully triaged blockers, explicit red contracts and isolated fixture plan. No real provider requests. **G S F** on the inherited tree before adding red fixtures. No SQL. Preserve evidence and discard only disposable fixture state on rollback.

### K02 · Deliver permission-aware full-text search first

- **Depends on D4.1.** apps/api-server/src/{app,middleware/auth,middleware/rls,middleware/require-workspace,middleware/rate-limiter}.ts, new routes/search.ts and lib/search-service.ts, packages/database/src/{document-access,session}.ts and packages/types/src.
- **Tests.** Add tests/integration/search.test.ts and tests/security/search-isolation.test.ts. Cover title/body ranks, punctuation, stop words, query bounds, ties, no matches, same title in two tenants, owner, restricted admin, explicit none, archived and revoked sessions. Inspect a representative query plan against idx_documents_fts. Confirm a title-only update is immediately discoverable.
- **Acceptance.** Authenticated API returns only permitted current rows with Qdrant and LiteLLM unavailable. Test 401/403/429/503 and redaction. **G S F**. No SQL expected. Withdraw the route on authorization regression.

### K03 · Make job delivery recoverable

- **Depends on D4.2–D4.3.** packages/database/src/{types,index}.ts, next additive migration, packages/jobs/src/{boss,queues,idempotency}.ts, apps/workers/src/main.ts, apps/collab-server/src/{snapshot-service,live-edit}.ts and apps/api-server/src/lib/document-service.ts. Review migration 0019 and packages/database/src/scoped-db.ts before choosing permitted write paths.
- **Work.** Capture pending changes transactionally, preserve existing producer startup and implement bounded repair without adding a broker. Protect derived state with least privilege. Keep unimplemented consumers dormant or pending. Never acknowledge a stub as indexed. Preserve real queue access for invitations.
- **Tests.** Extend tests/integration/cross-instance-fencing.test.ts and packages/jobs/src/jobs.test.ts. Add tests/integration/index-delivery.test.ts for rollback, crash between commit and send, null send, singleton collision, duplicate delivery, worker restart, queued legacy payload, two newer generations and old work arriving last. Check that a failed index never invalidates a committed save.
- **Acceptance.** The latest desired state remains recoverable through restart without a user resave. **G M S F W**. Tentative next migration 0024 only after inspecting the actual ledger. Pause new processing on rollback and retain pending state. No down migration.

### K04 · Guard Qdrant and LiteLLM boundaries

- **Depends on D4.4.** packages/vector-store/src/{client,index,setup-collections,health}.ts, packages/ai-gateway/src/{client,gateway,health}.ts, packages/config/src/env.ts, config/litellm_config.yaml and scripts/health-check.sh.
- **Work.** Encapsulate the raw client, restrict vector operations and validate filter construction. Verify existing collection dimension, distance and payload indexes, including partial setup. Fail semantic readiness on mismatch. Validate embedding response count, index mapping, finite values, dimension and model consistency. Bound batches, response size, cancellation, retries and timeouts. Keep the core-only startup path.
- **Tests.** Expand packages/vector-store/src/vector.test.ts and packages/ai-gateway/src/ai-gateway.test.ts. Replace the hand-built invariant 1 fixture with captured real adapter requests, runtime missing-scope rejection, call-site checks and real filtered Qdrant results. Simulate malformed responses, wrong space, 429, timeout and unavailable endpoints.
- **Acceptance.** No raw search bypass, no generation calls, no implicit provider egress and no silent re-creation. **G S F V** with a local embedding double. No SQL. Disable semantic operations on mismatch and retain existing collections.

### K05 · Derive deterministic chunks and schedule only necessary work

- **Depends on D4.5–D4.6.** apps/workers/src/handlers/index-document.ts, a new chunking module under apps/workers/src, packages/jobs/src/queues.ts and apps/collab-server/src/snapshot-service.ts for extraction characterization.
- **Work.** Validate identity and generation with isCurrentIndexVersion. Check committed SQL projection fidelity. Use the §7 starting target of 512 tokens with 128 overlap subject to the selected tokenizer. Preserve Unicode boundaries, deterministic ordering, progress on long unbroken input and bounded payload sizes. Never present character counts as measured model tokens. Separate dirty content from metadata-only work.
- **Tests.** Add chunk fixtures and tests/integration/index-pipeline.test.ts. Cover blank bodies, legacy generation zero, unchanged manual versions, title-only edits, identical paragraphs at different indexes, markup, emoji, deletion, shortened documents, restore to identical text and stale generation. Verify exact job payload and no user-content logs.
- **Acceptance.** Replaying current input yields identical chunks. A changed chunk schedules bounded embedding work. A clean body can still refresh the title, generation or ACL. **G F V**, add **S W** if touching publication. No SQL expected. Stop dispatch while retaining desired state if extraction differs.

### K06 · Embed and publish a convergent document index

- **Inputs.** apps/workers/src/{main,health,handlers/embed-document}.ts, packages/ai-gateway/src/client.ts, packages/vector-store/src and the K03 state. Use only the approved model configuration.
- **Tests.** Add tests/integration/embedding-worker.test.ts. Crash before and after upsert, interrupt a multi-batch write, change title or role in flight, reorder two generations, retry an identical chunk and simulate collection loss. Verify exact point identities, complete payloads, shape, counts and cleanup bounds. Test model changes and delayed writes after timeout.
- **Acceptance.** startWorkers registers embed.document only when configured. Duplicate execution converges without duplicate points. Partial or stale generations cannot be advertised as complete. Latest state is restored after repair and unchanged chunks avoid unnecessary model calls. **G S F V**. No SQL expected. Pause embedding and serve full-text only on drift.

### K07 · Synchronize permissions and reconcile lifecycle changes

- **Inputs.** apps/api-server/src/lib/{workspace-service,invitation-service,document-permission-service,document-service}.ts, apps/workers/src/handlers/permissions-sync.ts, migrations 0017 and 0019, packages/database/src/document-access.ts and proposed scripts/reindex-documents.cjs.
- **Work.** Cover add, acceptInvitation, role change, remove, override set/remove, owner precedence, archive/unarchive, version restore and deleteWorkspace cascades. Recompute the entire sorted permitted list from authoritative rows per document. Compare with actual user-scoped decisions. Reconcile out-of-band SQL changes, regrants and missed work. Keep cleanup identities available after cascades. Scope repair by workspace with bounded pages, dry run, resumable cursor and explicit limits.
- **Tests.** Add tests/integration/permission-sync.test.ts and reindex fixtures. Pause consumers through revoke → grant → revoke, run duplicate and conflicting jobs, change access mid-embed, repeat a backfill during editing, restore into a new empty collection and check a second tenant remains untouched. Compare embedding call counts before and after pure ACL changes.
- **Acceptance.** ACL-only changes use metadata writes. Removed and stale points converge without a resave. A full rebuild works through normal queues even after prior success. **G S F V**. Use K03 schema. On cleanup uncertainty halt the affected worker, keep pending work and reject unverified results.

### K08 · Merge semantic and lexical results behind final SQL checks

- **Inputs.** K02 API, K04 adapters, K06–K07 confirmed state, packages/database/src/{session,document-access,scoped-db}.ts. Implement the §3 contract. Release SQL transactions before network calls.
- **Tests.** Extend tests/security/{invariant-1-qdrant-filter,invariant-2-workspace-isolation,invariant-6-permission-revocation,session-cutoff,route-boundary}.test.ts and tests/integration/search.test.ts. Hold stale vector ACLs through a revocation. Inject wrong workspace IDs, malformed candidates, denied high scores and old body hashes. Race the final SQL read with logout, disable, ACL mutation, archive, restore and workspace deletion. Verify all response fields and captured logs.
- **Acceptance.** Known synonym matches can be attributed to semantic search. Duplicate chunks produce one result. No denied text, ID, title, count or stale excerpt survives. Optional outages return labeled lexical results. Authorization failure returns no data. **G S F V**. No SQL. Fall back to verified lexical results only when that path remains safe.

### K09 · Integrate workspace search and indexing feedback

- **Inputs.** apps/web/src/components/layout/Topbar.tsx, new search components, apps/web/src/lib/api.ts, contexts/{AuthContext,WorkspaceContext}.tsx and app/(app)/workspaces/[workspaceId]/page.tsx. Preserve the dashboard's local filter as a distinct control.
- **Tests.** Add apps/web/src/__tests__/workspace-search.test.ts and extend scripts/browser-ui.cjs. Exercise keyboard opening, focus return, navigation, safe snippets, empty states, indexing, degraded search, retry, slow responses, switching accounts/workspaces, logout, access changes while open and stale deep links. Cancel obsolete requests and discard late responses. No offline reuse.
- **Acceptance.** A user can find and open permitted content through the compiled UI. Indexing status is independent of editor save status. Revocation and context changes clear stale results and navigation rechecks access. **G S F W V P**. No SQL. Hide the new surface if the contract regresses.

### K10 · Prove recovery, security, freshness and release boundaries

- **Inputs.** All earlier rows, .github/workflows/ci.yml, Dockerfile, scripts/{build-images.sh,smoke-images.cjs,recovery-drill.cjs}, packages/config/src/metrics.ts and tests/integration/{live-revocation,cross-instance-fencing,distributed-room}.test.ts.
- **Work and tests.** Add a mandatory isolated search lane with pinned verified inputs and a separate provider qualification run. Exercise synthetic mixed-tenant data, duplicate deliveries, missing indexes, service failure, unauthorized candidates and full rebuild. Rehearse recovery from restored SQL and objects into fresh derived state. Check worker packaging, bounded queue backlog, freshness, relevance, redaction and editor latency under indexing load.
- **Acceptance.** **G S F W V P R** and all §6 conditions. No migration expected. Publish PHASE_4_FINAL_REPORT.md with artifact identities, commands, test counts, measurements, failed runs, unverified claims and rollback. If any critical gate is unresolved, record partial completion and return to the owning row. Keep search disabled where unqualified.

## 5. Verification gates and safe execution

The commands below are for a future authorized implementation run. Use the [Phase 2 PowerShell setup](PHASE_2_HANDOFF.md) and recheck the live targets. Require localhost port 5433, knowledge_test, knowledge_app runtime, a separate migration identity, Redis DB 1, MinIO on port 9000 with snapshots and versions, and mock email. Confirm isolated vector and gateway targets before any optional-service writes. Never rely on ambient credentials or send existing workspace data to a model.

| Gate | Required evidence |
|---|---|
| G · Every row | Reproduce first. Run named tests with pnpm test followed by their paths, pnpm lint --force, pnpm typecheck --force and git diff --check. Inspect untracked files as well as tracked changes. Record actual red and green counts. |
| S · Security | Set `$env:REQUIRE_DB = '1'` in the PowerShell process. Run `pnpm test:security` against the runtime identity. Once vector retrieval exists, include actual query-path verification in V. An unavailable required dependency is a failed prerequisite. |
| F · Full | Run `pnpm test` with mandatory DB setup. Record setup errors, timeouts and skipped tests separately. Keep the existing core-only lane runnable without Qdrant or LiteLLM. |
| M · Migration | Inspect the ledger before allocating additive SQL. Exercise clean and populated disposable targets, rollback within a test transaction, concurrent runners, preserved grants and data, negative user access and repeat no-op. Only then run `pnpm db:migrate` against the verified local test DB. Include S and F. Never edit 0001–0023. |
| W · Collaboration | Run the three K10 collaboration suites, the two-tab Chrome fixture from PHASE_2_FINAL_REPORT.md and applicable compiled UI cases. Retain ticket, FTS outage, save, restore and session cutoff assertions. Test-only processes do not authorize distributed mode. |
| V · Search integration | Start fresh private Qdrant and a controlled embedding endpoint using synthetic fixtures. Require real SQL, pg-boss and Qdrant writes, observed request filters and actual results. Fail the dedicated lane on missing services, empty fixtures, an unasserted branch or an unexpected provider call. Include a separate core-only outage run. No unfiltered vector search even for diagnostics. |
| P · Packaging | Run a clean frozen install in an isolated build context, production `pnpm build --force`, `node scripts/browser-ui.cjs`, `bash scripts/build-images.sh` and `node scripts/smoke-images.cjs`. Inspect runtime dependencies and logs. Do not publish. |
| R · Final rehearsal | Run `node scripts/recovery-drill.cjs` plus the proposed search rebuild checks. Execute separately approved real LiteLLM qualification on synthetic data and record model, dimension, cost, request count and freshness. Keep provider qualification open if no authorized endpoint is available. |

## 6. Acceptance measurements

The following are proposed local fixtures. They are independent of the production qualification and do not redefine PRD targets.

1. **Freshness.** Use a single monotonic harness clock from the client edit through commit, enqueue, pickup, embedding, vector acknowledgement and first authorized API result. Record both edit-to-visible and commit-to-visible. Poll the actual branches independently, so lexical fallback cannot satisfy semantic freshness. Confirm that the returned generation or tested content corresponds to the edit. Include 30 or more isolated edits plus a continuous 60-second session with retained markers, title-only changes, deletion and restore. Count timeouts and missed markers as failures. Report p50, p95, max and every miss against the strict under-5-second target on healthy paths. Measure cold start, outages and backlog recovery separately. Record polling resolution and service versions.
2. **Collaboration.** Repeat the Phase 3A 101-editor and observer test three times with indexing active and at least 100 matched updates per run. Require p95 below 150 ms on each run, no drops or unauthorized frames, and SQL, object and decoded post-restart agreement. Exercise unavailable providers during saves. Keep image builds separate. Retain adverse runs and record host pressure.
3. **Isolation.** Use two workspaces with identical titles, distinct canary text, users with overlapping memberships and a restricted admin. Test a fresh session, revoked family, disabled account and a viewer with document-level denial. Assert zero unauthorized exposure through either branch, scores, counts, snippets, logs, browser state or clicks. Verify PostgreSQL denial while permission sync is paused.
4. **Relevance and cost.** Freeze a synthetic labeled corpus before tuning. Include precise keywords, paraphrases with no lexical overlap, title matches, duplicates and no-match controls. Require each designated positive in the top five on the intended branch and no prohibited controls. Report top-five hit rate, ranking misses, embedding calls, tokens where available and estimated cost by run. No raw search analytics or invented click-through claims.
5. **Recovery.** Compare desired and confirmed document counts, point IDs, content hashes, titles and permitted users after lost jobs, worker crash, stale writes and a fresh-collection rebuild. Require no outstanding unexplained pending work, stale tails or extra embedding calls on a clean repeat. Report terminal jobs and how to replay them. Restoring derived data must never change source history.

## 7. Checkpoints and stop conditions

Before each row, check the remaining execution budget where exposed. Split work at a safe checkpoint if needed. Record revision, changed and untracked paths, migration state, approvals, red cases, commands, counts, timings, open findings and exact next operation in [progress](PHASE_4_PROGRESS.md), [decisions](PHASE_4_DECISIONS_REQUIRED.md) and [handoff](PHASE_4_HANDOFF.md). On interruption preserve changes and verify actual files before resuming. Never infer completion from elapsed time.

Advance on recorded acceptance only. Pause dependent work on an unresolved architecture choice, unsafe target, missing required provider permission or unexplained failed gate. Preserve useful independent evidence. No automatic commits, pushes, deployment, destructive resets, resource pruning, real mail or activation of generation handlers. Stop for owner review at the Phase 4 engineering exit.
