# Run records (append only)

One file per workflow run, named `<date>-<workflow>.md`, written from the run's returned `record`. Never edit or delete
a record: a later run adds a new file. `iqc-weekly-review` reads this folder to find repeated failures and proposes
lines for `../CONSTRAINTS.md`; the lead adds them after approval.

Saved workflows: `.claude/workflows/iqc-fix-loop.js` (findings in, fixed or founder list out) and
`.claude/workflows/iqc-weekly-review.js` (proposals only).
