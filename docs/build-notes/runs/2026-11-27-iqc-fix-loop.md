# Fix loop 2026-11-27 (run wf_c92aeef3-972)

0 verified, 10 sent to the founder list, of 10. The fixers reported 9 of 10 done (N4: no safe rule, below), but no fix
reached a verifier: the checks step failed in both rounds. Condensed from the run's returned record, which repeated the
same check output under every finding.

## Why the checks failed (a checks-step bug, not the fixes)
- Round 1: one agent help line over 100 columns (a real failure, fixed in round 2). The checks agent ran
  `bundle.mjs --stamp`, which changes the download's SHA-256, but was told to write nothing else, so `agents.html`,
  `llms.txt` and `llms-full.txt` (which print that SHA-256) were stale: `site/build.mjs --check` and e2e test 48 failed.
  `site/tools/check.mjs` crashed at startup on `axe-core/axe.min.js` (it runs from the repository root, where the lead's
  run found it).
- Round 2: the same stale outputs; `check.mjs` was started and not waited for.
- The lead then ran `node site/build.mjs` and every check by hand: 224/224 unit, 55/55 app and e2e (3 known TODOs for the
  landing brief), 3,309 build assertions. The workflow's checks prompt now runs `node site/build.mjs` after the
  rebuild, runs from the repository root and waits for `check.mjs`; it also has a `verifyFirst` mode.

## Findings
- **D1** (core) founder decision 1: station-keys-not-listed is a review item. Fixer: done.
- **N1** (core) backup copy of a station ledger. Fixer: done (two rounds; an older full backup case added in round 2).
- **N2** (core, agent/src/audit.mjs) a ledger kept elsewhere rooted at the lab folder. Fixer: done.
- **N3** (core) empty pin file: new problem `pin-file-empty`. Fixer: done.
- **N4** (core) shared pin file fails a single-station audit. Not done: no rule keeps R3. A pin line holds only the
  ledger id, record number, link and time, so a restarted ledger re-pinned into the same file looks exactly like another
  station's lines. A tried rule (other missing ids become review once the folder's own ledger is pinned) turned the HON-1
  restart from fail into review and was reverted; a guard test pins the current strict rule. Proposals for the founder:
  (a, recommended) a repeatable flag naming the ledger ids the audit covers (pins of other ids become a note; each named
  id must be audited and match its pins; the folder's own ledger must be named); (b) station name and folder on new pin
  lines; (c) accept review instead of fail for that case; (d) docs only: one pin file per station.
- **N5** (core) pass sentence counts only approved steps, by key. Fixer: done.
- **N6** (core) renamed station ledger: one `pin-ledger-missing` problem per ledger id with the likely cause. Fixer: done.
- **D1-agent**, **D1-app**, **D1-copy**: CLI and MCP help, the app hint and demo station key, the docs. Fixers: done.
- `site/tools/check.mjs`: the core fixer re-pinned the app budget (core 53.5 to 56.3 KB gzipped; 182 KB, js 92 KB) with a
  dated comment.

## Proposed CONSTRAINTS.md lines
- Added by the lead 2026-11-28: run `node site/build.mjs` after `bundle.mjs --stamp`; suspect the checks step first
  when every finding fails on the same check.
