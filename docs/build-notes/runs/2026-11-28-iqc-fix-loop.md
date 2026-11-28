# Fix loop 2026-11-28 (run wf_d244a0d8-290)

Meant as a verify-only run (`verifyFirst`) on the 7 fixed findings of the 2026-11-27 run. The launch by name ran the
copy of the workflow loaded at session start, without `verifyFirst` and without the corrected checks step, so it ran
two more fix rounds and the checks step failed again on the stale `agents.html`, `llms.txt` and `llms-full.txt`.
The run returned 0 verified, 7 for the founder. Agent tokens: about 0.9M (the 2026-11-27 run: about 1.5M).

## What the fresh fixers found (they did not write the 2026-11-27 fixes)
- D1, N1, N3, N5, D1-surfaces: checked through the CLI (and MCP and app tests where they apply); no change needed.
- N2: a wrong root still passed. A ledger kept at `store/bio.ledger.jsonl` seals `lab/bio`; a copy of the sealed file
  sits at `lab/plate.csv`; `lab/bio/plate.csv` is changed. `iqc audit lab --ledger store/bio.ledger.jsonl` said PASS
  and listed the changed file only as never sealed. Fixed in `agent/src/audit.mjs` and core: now a review item that
  names the folder inside that may be the sealed one, with the command to audit it.
- N6: one gap in the station-key-not-found message (now names a rename or move and how to pass it).

## Lead's checks after the run
- `node site/build.mjs`, then: 232/232 unit, 55/55 app and e2e (3 known TODOs), 3,309 build assertions.
- N2 by hand (the lead did not write it): the attack gives REVIEW (exit 3); auditing `lab/bio` with the ledger gives
  FAIL (exit 1, the changed file); after restoring the file, PASS.

## Proposed CONSTRAINTS.md lines
- Added by the lead: launch an edited saved workflow by `scriptPath`; run the checks by hand and send only the
  unverified findings.
