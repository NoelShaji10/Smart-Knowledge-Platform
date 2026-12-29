# Phase 3 · Resume instructions

29 December 2026 · The owner approved the completed Phase 3A engineering checkpoint in PHASE_3A_FINAL_REPORT.md. A01–A15 passed locally and the candidate fingerprint still matches. R1–R3 remain in force.

Next action — Await separate scope for the next milestone. No implementation or tests remain for Phase 3A. Preserve the uncommitted candidate and all 23 migrations. Phase 3B remains deferred.

On resume read AGENTS.md, PRD.md, docs/ARCHITECTURE.md, PHASE_2_DECISIONS.md, PHASE_3_IMPLEMENTATION_PLAN.md, PHASE_3A_EXECUTION_PLAN.md, PHASE_3_DECISIONS_REQUIRED.md, PHASE_3_PROGRESS.md and this file. Run `git status --short -uall`, `git rev-parse HEAD`, `git diff --stat` and `git diff --cached --stat`. Compare actual files to the ledger and check the A01 manifest results. Recheck actual progress before running any gates. Review baseline a3a7a07. Preserve local edits. Use the pinned setup in PHASE_2_HANDOFF.md only after checking the target.

Follow A01–A15 automatically within an authorized implementation run. D1–D9 use Option A as planning direction. R2 affects A04 attribution, R1 affects A05 session contracts and R3 affects A08 restore behavior. Do not infer approval for unresolved designs. Check available budget before each row. On interruption inspect actual changes, retain partial files and record the last completed operation, pending tests, risks and exact next command. Update this file, PHASE_3_PROGRESS.md and the persistent log in PHASE_3_DECISIONS_REQUIRED.md at each checkpoint. Resume from the last verified row without assuming completion.

Stop at the engineering exit. Real-user qualification, deployment and AI implementation require separate instructions. Keep distributed mode off. Never automatically commit or push.
