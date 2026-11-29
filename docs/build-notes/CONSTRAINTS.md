# Constraints for every agent run

Every agent working in this repository reads this file first, before its task. It holds two things: the standing
rules (pointers, so each rule lives in one place) and the corrections learned in earlier runs, one dated line each.
A correction goes here once, instead of into a chat message that is gone the next day.

Agents never edit this file. A run that finds a new correction proposes the line in its report; the lead adds it
after the founder or the lead approves it.

## How to work (founder, 2026-11-29)

- Think before coding: ask when unsure; don't silently pick one interpretation and run with it.
- Simplicity first: the minimum code; any overengineering shows at a glance.
- Surgical edits: touch only what the task needs; don't fix up neighboring code on the way.
- Goal-driven: turn a fuzzy instruction into a target you can check before you start.

## Standing rules (read the source when the task touches it)

- Repository layout, commands and file ownership: `AGENTS.md`. Never edit `index.html` or `ui/landing.*` unless the
  task says the landing page is yours.
- Wording: `site/tools/wording.mjs` and `site/build.mjs` section 7. "Tamper-evident", never "cannot be altered",
  "compliance ready" or "guaranteed"; present tense only for what works, "Upcoming" for the rest; no email address;
  no vendor, company or MCP client names on the site.
- Patents: `docs/patent-guardrails.md`. No blockchain or distributed ledger, no network anchoring, no registry, smart
  contract or token, no hosted service that serves records to third parties, no instrument operating logs. Keep
  `--pin-file` (founder decision).
- The marketing site never mentions trading, price, staking, wallets or the IQC token.
- Never name or hint at the founder's employer. Keep the line that the project is built on the founder's own time and
  not affiliated with or endorsed by any employer, with a link to joseqc.com.
- No AI-generated imagery; fonts are self-hosted OFL fonts only.
- Visual design: `DESIGN.md` (layout, type, color, spacing); every page follows it.
- Git: work on the session branch, never force-push, never rewrite history, no pull request unless asked. Nothing
  goes to `main` (the live site) without the founder's approval for that push.
- Outward actions (npm publish, registry or directory submissions, posts, scheduled tasks) need the founder's approval.

## Corrections from earlier runs

- 2026-10-30 · A fixer's own report is not evidence. The fresh-context re-test found 2 of 14 "fixed" critical attacks
  only partly fixed. Every fix round ends with a verifier that did not write the fix.
- 2026-10-30 · Run the deterministic checks (the commands in `AGENTS.md`) before any verifier agent: they are free
  and reject the most.
- 2026-10-30 · A change to `core/` or `agent/src/` is not done until `node agent/tools/bundle.mjs --stamp`, then
  `node agent/tools/mcpb.mjs --server-json`, have run; `node site/build.mjs --check` fails until the SHA-256 in
  `index.html` matches.
- 2026-10-30 · A change to core's audit results regenerates the fixtures with `node core/test/make-fixtures.mjs --write`
  and says in the report which expected values moved and why.
- 2026-10-30 · Core growth breaks the app's first-load budget in `site/tools/check.mjs`. Re-pin only with a dated
  comment there and a line in the run's report; never raise a budget silently.
- 2026-10-30 · `node site/tools/check.mjs` is long and a worker restart kills it (exit 137): run it in the
  background and read its result file. The Overview story timing check can fail on a slow container; re-run that page
  once with `--only=`, and treat a second failure as real.
- 2026-10-30 · Never claim a ledger "was not cut" or that records cut from its end are caught unless a pinned head
  (`--pin-file` or `--expect-head`) was checked.
- 2026-10-30 · Use "Node.js 22 or later" everywhere; exit codes are 0 pass, 3 review, 1 fail, 2 usage error.
- 2026-10-30 · Never push an empty commit or close and reopen to re-run CI.
- 2026-11-28 · After `node agent/tools/bundle.mjs --stamp`, run `node site/build.mjs`: `agents.html`, `llms.txt` and
  `llms-full.txt` print the download's SHA-256, and `node site/build.mjs --check` fails until they match.
- 2026-11-28 · When every finding in a round fails on the same check, suspect the checks step first: the lead reruns
  the checks by hand before any retry (the first fix loop spent a full retry round on a checks-step bug).
- 2026-11-28 · After editing a saved workflow, launch it with `scriptPath: ".claude/workflows/<name>.js"`, never by
  name: a launch by name ran the copy loaded at session start and spent a full fix round the lead had meant to skip.
- 2026-11-28 · Before launching a fix loop on findings whose fixes are already in the tree, run the checks by hand and
  send only the unverified findings; two loops on 10 findings cost about 2.4M agent tokens, mostly on repeated checks.
- 2026-11-27 · A retry carries the reason the last attempt failed. A finding that fails twice goes to the founder's
  list (`needs-founder` in the run report) and no agent touches it again in that run.
