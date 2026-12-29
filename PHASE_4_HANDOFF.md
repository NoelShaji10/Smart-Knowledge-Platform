# Phase 4 handoff

29 December 2026 · Planning only

**Next action** — Review [D4.1–D4.6 and the audit boundary](PHASE_4_DECISIONS_REQUIRED.md) with the owner. No implementation approval has been recorded. Once authorized, begin K01 in the [implementation plan](PHASE_4_IMPLEMENTATION_PLAN.md) by verifying the actual candidate and safe local targets before running the inherited gates. No workstream is partially implemented.

1. Read AGENTS.md, PRD.md, docs/ARCHITECTURE.md, PHASE_2_DECISIONS.md, PHASE_3_DECISIONS_REQUIRED.md, PHASE_3A_FINAL_REPORT.md and PHASE_3B_RELEASE_CHECKLIST.md. Then read the Phase 4 plan, decisions, [progress](PHASE_4_PROGRESS.md) and this file.
2. Inspect `git status --short -uall`, `git rev-parse HEAD`, `git diff --stat`, `git diff --cached --stat` and actual source changes. Preserve the uncommitted 3A tree. Its recorded fingerprint is 268b1f3e4a8d1550c06a8f404694af20a9c7c2a1dde2187793b05ddd6f68a934. Exclude the four new Phase 4 planning documents when comparing against that historical fingerprint. Establish a separate inventory for Phase 4.
3. Check available budget and resume at the first unverified operation. After each workstream update all three records. Preserve partial files, record the last completed operation and name outstanding tests. Do not repeat valid checks unless the inputs changed.
4. Keep distributed deployment off. Use synthetic data and isolated targets. No automatic commits or pushes, production changes, external provider requests, real-user release, Q&A or suggestion implementation. Explicit authorization is required for any change in scope.
