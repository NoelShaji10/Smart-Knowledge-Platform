# Phase 2 handoff

Read AGENTS.md, PHASE_2_IMPLEMENTATION_PLAN.md, PHASE_2_DECISIONS.md, PHASE_2_PROGRESS.md and this file. Inspect git status, tracked diff and untracked fixtures. Preserve existing reports and plan. No commits or pushes.

**Phase 2 passed locally on 14 December 2026.** No partial workstream. Next action is owner review of PHASE_2_FINAL_REPORT.md and the uncommitted changes including new files. Do not repeat completed work, enable distributed mode, deploy, commit or push without authorization. Preserve all 20 applied migrations. No production changes.

### Historical checkpoints
 W1, W2 and W4a approvals are recorded. Migration 0016 applied only to knowledge_test. W4a added no migration. Preserve all uncommitted work including tests/integration/fixtures and packages/database/migrations/0016_committed_recovery.sql. W4a passed 24/24 uncached tasks, 27/27 strict security tests and 922/922 full tests. Both entry points passed production-mode startup checks locally. See PHASE_2_PROGRESS.md for files and risks. W6a passed 24/24 uncached, 27/27 strict, 950/950 full and git diff --check. 0017_effective_document_permissions.sql applied to knowledge_test. Ledger after W6a 17/17. Never edit applied SQL. No numerical budget reported.

W4b passed 957/957, strict 27/27 and uncached 24/24. W6b applied 0018_audit_privileges.sql only to knowledge_test. Ledger after W6b 18/18. After moving privileged auth transactions to services and correcting the persistence spy, focused 32/32, uncached 24/24, mandatory security 29/29, full 961/961 across 96 files and git diff --check passed. No partially implemented workstream. See PHASE_2_PROGRESS.md for file inventory, commands and residual risks.

W3a Option A approved and implemented. 0019_workspace_access_revision.sql applied only to knowledge_test, ledger 19/19. Never edit applied migrations. Preserve all changes including access-dispatch.ts, live-revocation.test.ts and fixtures/revocation-node.ts. Final uncached 24/24, mandatory security 29/29, full 981/981 across 97 files, git diff --check clean. Real two-process revocation passed. Local load p95 19.01 ms with 101 writers plus an observer. See PHASE_2_PROGRESS.md for the earlier 528.07 ms outlier and deployment constraints.

W3b verified on 14 December, Option A approved. No new migration. Latest local verification 988/988 across 98 files, forced typecheck 24/24, mandatory security 29/29 and two-tab Chrome smoke passed. Preserve apps/web/src/lib/read-cache.ts, apps/web/src/__tests__/offline-read.test.ts and tests/integration/fixtures/offline-{browser.ts,client.tsx}. See PHASE_2_PROGRESS.md for limitations, command and inventory. Offline read is restricted to the authenticated in-memory session, at most 15 minutes and never beyond token expiry. Cold launch locked. No offline writes or merging.

**W5 verified** Option A approved. 0020_restore_epoch.sql rehearsed on 2174 documents and applied only to knowledge_test. Ledger matches all 20 files. Final uncached 24/24, mandatory security 29/29, independent-process 7/7, Chrome smoke passed, full 995/995 across 99 files in 235.91 s, p95 5.79 ms. git diff --check passed. Preserve cluster.ts, presence.ts, distributed-room.test.ts, fixtures/cluster-node.ts and all earlier work. See progress and final report for corrections, environment, remaining risks and release dependencies.

Use this PowerShell process setup before verification, then check actual runtime identity and Docker service health. No env file edits.

```powershell
$phaseVars = Get-Content -Raw -LiteralPath .env.test | ConvertFrom-StringData
foreach ($phaseName in @('DATABASE_URL','MIGRATION_DATABASE_URL','REDIS_URL','MINIO_ENDPOINT','MINIO_ACCESS_KEY','MINIO_SECRET_KEY','QDRANT_URL','LITELLM_URL')) {
  [Environment]::SetEnvironmentVariable($phaseName, $phaseVars[$phaseName], 'Process')
}
foreach ($url in @($env:DATABASE_URL,$env:MIGRATION_DATABASE_URL)) { if (([uri]$url).Host -ne 'localhost' -or ([uri]$url).Port -ne 5433 -or ([uri]$url).AbsolutePath -ne '/knowledge_test') { throw 'Unexpected test database' }}
if ($env:REDIS_URL -ne 'redis://localhost:6379/1' -or $env:MINIO_ENDPOINT -ne 'http://localhost:9000') {throw 'Unexpected test services'}
$env:NODE_ENV = 'test'
$env:EMAIL_PROVIDER = 'mock'
$env:REQUIRE_DB = '1'
node -e "const {Client}=require('./packages/database/node_modules/pg'); const c=new Client({connectionString:process.env.DATABASE_URL});c.connect().then(()=>c.query('select current_database(), current_user')).then(r=>console.log(r.rows)).finally(()=>c.end())"
```
