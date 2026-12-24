# ops/archive

Build machinery and plans the repository no longer uses, moved here on 2026-12-24 (backlog #134). Each file keeps its name and its folder from before the move.

- `controller/`: the old build controller, which `npm run agent:run` started. The script is gone from `package.json`.
- `tasks/`: the task files the controller wrote.
- `run-phase1.cmd`: the command file that started Phase 1 of `ops/plans/assessment-restructure.md` through the controller.
- `briefs/project.md`: the short project brief only the controller loaded. `CLAUDE.md` is the current brief.
- `plans/enrollment-and-accounts.md` and `plans/program-detail-pages.md`: two finished plans.

Nothing here runs, and no session reads it by default: "How builds run" in `CLAUDE.md` says how builds run now. The history is in `git log`, and `git log --follow <file>` follows a file across the move.
