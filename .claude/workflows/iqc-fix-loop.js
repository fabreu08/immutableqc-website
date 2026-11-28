export const meta = {
  name: 'iqc-fix-loop',
  description: 'Fix a list of findings: fixers by area, the repo checks first, a fresh verifier per finding, one retry with the reason, then the founder list',
  whenToUse: 'A list of review findings to fix in immutableqc-website. args: {date: "YYYY-MM-DD", findings: [{id, area: core|agent|app|copy, title, detail}], browser?: false, dryRun?: true, verifyFirst?: true (round 1 skips Fix and Gate: the fixes are in the tree and the lead ran the checks)}',
  phases: [
    { title: 'Fix', detail: 'core first (main model), then agent, app and copy in parallel (Sonnet)' },
    { title: 'Gate', detail: 'rebuild the generated files, run the repo checks; a failure skips verification' },
    { title: 'Verify', detail: 'a fresh agent per finding that did not write the fix tries to reproduce it' },
  ],
}

// Stop condition, in counts: every finding ends "fixed" or "needs-founder".
// Hard caps: 2 rounds; one fixer per area per round; one gate per round; one verifier per open finding per round.
// The lead appends the returned `record` to docs/build-notes/runs/ (append only) and proposes CONSTRAINTS.md lines.

const ROUNDS = 2
const AREAS = ['core', 'agent', 'app', 'copy']
const MODEL = { core: undefined, agent: 'sonnet', app: 'sonnet', copy: 'sonnet' }
const DIRS = {
  core: 'core/ (the rules; regenerate fixtures with node core/test/make-fixtures.mjs --write when results move)',
  agent: 'agent/src, agent/test, agent/README.md',
  app: 'app/',
  copy: 'README.md, AGENTS.md, site/pages/, skills/, the pins in site/build.mjs and the wording expectations in e2e/',
}
const PRE = 'Read docs/build-notes/CONSTRAINTS.md and AGENTS.md first and follow them. Work in the current repository. Do not commit or push.'

const FIX = {
  type: 'object', required: ['results'],
  properties: { results: { type: 'array', items: { type: 'object', required: ['id', 'done', 'note'],
    properties: { id: { type: 'string' }, done: { type: 'boolean' }, files: { type: 'array', items: { type: 'string' } }, note: { type: 'string' } } } } },
}
const GATE = {
  type: 'object', required: ['pass', 'failures'],
  properties: { pass: { type: 'boolean' }, failures: { type: 'string', description: 'first failing assertion per failing command, at most 15 lines in all; empty when pass' } },
}
const VERDICT = {
  type: 'object', required: ['verdict', 'evidence'],
  properties: { verdict: { enum: ['fixed', 'partly', 'not-fixed'] }, evidence: { type: 'string', description: 'at most 3 sentences with the command you ran' }, constraint: { type: 'string', description: 'optional: one CONSTRAINTS.md line this finding teaches' } },
}

const findings = Array.isArray(args?.findings) ? args.findings : []
if (!findings.length) throw new Error('args.findings is empty')
if (!/^\d{4}-\d{2}-\d{2}$/.test(String(args?.date || ''))) throw new Error('args.date must be YYYY-MM-DD')
for (const f of findings) if (!f.id || !AREAS.includes(f.area)) throw new Error(`finding ${f.id}: area must be one of ${AREAS.join(', ')}`)

if (args.dryRun) {
  const counts = Object.fromEntries(AREAS.map(a => [a, findings.filter(f => f.area === a).length]))
  const most = ROUNDS * (AREAS.filter(a => counts[a]).length + 1 + findings.length)
  log(`dry run: ${findings.length} findings, at most ${most} agents`)
  return { dryRun: true, counts, mostAgents: most }
}

const state = findings.map(f => ({ f, status: 'open', reasons: [], notes: [], constraint: '' }))

const fixPrompt = (area, items, round) => `${PRE}
You are the ${area} fixer, round ${round}. Fix these findings, working mainly in ${DIRS[area]}; edit another file only when the fix needs it, and name it.
For each: the smallest change that fixes it, and a test that fails before and passes after (for copy: the lint or e2e expectation that pins the wording). When an id appears in docs/build-notes/reports/adversarial-review.md, read its full text there.
${items.map(s => `- [${s.f.id}] ${s.f.title}: ${s.f.detail || ''}${s.reasons.length ? `\n  Earlier attempts failed: ${s.reasons.join(' | ')}` : ''}`).join('\n')}
Do not run agent/tools/bundle.mjs or agent/tools/mcpb.mjs: the checks step does. Run your area's tests before you return.`

const gatePrompt = round => `${PRE}
You run checks; you do not fix anything. Edit no file except what step 1 writes. Run every command from the repository root.
1. node agent/tools/bundle.mjs --stamp, then node agent/tools/mcpb.mjs --server-json, then node site/build.mjs (it rewrites agents.html, llms.txt and llms-full.txt, which print the download's SHA-256)
2. node --test core/test agent/test ui/test
3. node --test --test-concurrency=1 app/test e2e
4. node site/build.mjs --check
${args.browser === false ? '' : '5. node site/tools/check.mjs --json=/tmp/iqc-check-' + round + '.json, in the background; wait until it ends (it can take 20 minutes), then read the JSON. Never report it before it ends. Exit 137 or the Overview story timing alone: re-run that part once with --only=, and a second failure is real.'}
pass is true only if every command passed.`

const verifyPrompt = s => `${PRE}
You did not write this fix. Try to show that this finding still happens on the current tree: rerun its attack or repro, and one variant of it.
[${s.f.id}] ${s.f.title}: ${s.f.detail || ''}
(Full text in docs/build-notes/reports/adversarial-review.md when the id is there.) Edit no repository file; put scratch files under /tmp.
Say "fixed" only if you ran the repro and it no longer works. When unsure, say "partly" or "not-fixed".`

for (let round = 1; round <= ROUNDS; round++) {
  const open = state.filter(s => s.status === 'open')
  if (!open.length) break
  log(`round ${round}: ${open.length} open`)

  const skip = round === 1 && args.verifyFirst
  const fix = area => {
    const items = open.filter(s => s.f.area === area)
    if (!items.length) return Promise.resolve(null)
    return agent(fixPrompt(area, items, round), { label: `fix:${area}:r${round}`, phase: 'Fix', model: MODEL[area], schema: FIX })
  }
  const reports = skip ? [] : [await fix('core'), ...(await parallel(['agent', 'app', 'copy'].map(a => () => fix(a))))].filter(Boolean)
  for (const r of reports.flatMap(x => x.results || [])) {
    const s = state.find(x => x.f.id === r.id)
    if (s) s.notes.push(`r${round} fixer: ${r.done ? 'done' : 'not done'}: ${r.note}`)
  }

  const gate = skip ? { pass: true } : await agent(gatePrompt(round), { label: `gate:r${round}`, phase: 'Gate', model: 'sonnet', effort: 'low', schema: GATE })
  if (!gate || !gate.pass) {
    const why = gate ? gate.failures : 'the checks agent returned nothing'
    log(`round ${round}: checks failed, verification skipped`)
    for (const s of open) s.reasons.push(`round ${round} checks failed: ${why}`)
    continue
  }

  const verdicts = await parallel(open.map(s => () =>
    agent(verifyPrompt(s), { label: `verify:${s.f.id}:r${round}`, phase: 'Verify', model: 'sonnet', schema: VERDICT })))
  open.forEach((s, i) => {
    const v = verdicts[i]
    if (v && v.constraint) s.constraint = v.constraint
    if (v && v.verdict === 'fixed') s.status = 'fixed'
    else s.reasons.push(`round ${round} verifier: ${v ? `${v.verdict}: ${v.evidence}` : 'returned nothing'}`)
  })
}

for (const s of state) if (s.status === 'open') s.status = 'needs-founder'
const fixed = state.filter(s => s.status === 'fixed')
const founder = state.filter(s => s.status === 'needs-founder')
if (founder.length) log(`${founder.length} finding(s) go to the founder list after ${ROUNDS} rounds`)

const record = [
  `# Fix loop ${args.date}`,
  '',
  `${fixed.length} fixed, ${founder.length} for the founder, of ${state.length}.`,
  '',
  ...state.map(s => `- **${s.f.id}** (${s.f.area}) ${s.status}: ${s.f.title}${s.reasons.length ? `\n  - ${s.reasons.join('\n  - ')}` : ''}`),
  '',
  '## Proposed CONSTRAINTS.md lines (not applied)',
  ...(state.some(s => s.constraint) ? state.filter(s => s.constraint).map(s => `- ${args.date} · ${s.constraint}`) : ['- none']),
].join('\n')

return { fixed: fixed.map(s => s.f.id), needsFounder: founder.map(s => s.f.id), record }
