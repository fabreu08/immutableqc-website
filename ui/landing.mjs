// Immutable QC · ui/landing.mjs: the landing page's script (index.html). No library, no request, nothing stored.
//
// The page's hero is one real audit. On the first click, and only then, this script loads the app's demo lab
// (app/demo-agent.mjs: the sample folder sealed by an instrument key, a small analysis agent's two recorded steps, built in
// memory with core) and the app's worker pool (app/engine.mjs). Core audits the whole lab folder in this tab. Nothing is
// loaded before that click, so the page costs one script of this size.
//
// How the reviewer's margin maps core's result to the ledger's lines (index.html lists the lines; each has data-key):
//   - a file line (key = the sealed path) reads report.files: a problem of the report for that path and ledger (changed,
//     missing, ...) marks it fail with core's own message; any other state than "match" marks it review; "match" marks it pass.
//   - a step line (key = "step:<ledger label>:<record number>") reads report.steps: a problem or a for-review item of the
//     report whose records name that step marks it fail or review, with core's message; an output that does not match marks
//     it fail; otherwise it passes.
//   - a problem or for-review item that names no line (a ledger-level finding) is listed under the verdict, never dropped.
// The verdict line is core's verdict, its exit code (pass 0, review 3, fail 1, as the agent exits) and core's counts; the
// sentence under it is core's own summary. A line whose key core did not report is marked review, so a mismatch shows.
// "Change one reading" audits the same lab with one value of plate-07.csv edited in the folder's copy (demo-agent's edit).
const EXIT = { pass: 0, review: 3, fail: 1 }
const GLYPH = { pass: '✓', review: '!', fail: '✗' }
const WORD = { pass: 'passed', review: 'for review', fail: 'failed' }
const $ = (s) => document.querySelector(s)

const auditBtn = $('#audit'), changeBtn = $('#change'), verdictEl = $('#verdict'), card = $('#demo')
if (auditBtn && changeBtn && verdictEl && card) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  const rows = new Map([...document.querySelectorAll('#ledger li')].map((li) => [li.dataset.key, li]))
  let lab = null, busy = false
  auditBtn.hidden = changeBtn.hidden = false
  auditBtn.addEventListener('click', () => run(false))
  changeBtn.addEventListener('click', () => run(true))

  async function run(edited) {
    if (busy) return
    busy = true
    for (const b of [auditBtn, changeBtn]) b.setAttribute('aria-disabled', 'true')
    card.setAttribute('aria-busy', 'true')
    say('Auditing…', edited ? 'Changing one reading in the demo data, then checking the whole lab folder.' : 'Checking every file against its seal and every agent step against its inputs.')
    try {
      const [{ Pool }, demo] = await Promise.all([import('../app/engine.mjs'), import('../app/demo-agent.mjs')])
      const pool = new Pool({ size: 2 })
      try {
        if (!lab) lab = await demo.build({ pool })
        const { report } = await demo.audit(lab, { pool, edited })
        await show(report, edited ? demo.DEMO.edit : null)
      } finally { pool.terminate() }
    } catch (e) {
      say('The audit could not run.', String((e && e.message) || e))
    } finally {
      busy = false
      for (const b of [auditBtn, changeBtn]) b.removeAttribute('aria-disabled')
      card.removeAttribute('aria-busy')
    }
  }

  function say(line, sum, extra = [], verdict = '') {
    verdictEl.dataset.verdict = verdict
    verdictEl.replaceChildren(...[['v-line', line], ['v-sum', sum], ...extra.map((t) => ['v-extra', t])].map(([c, t]) => Object.assign(document.createElement('p'), { className: c, textContent: t })))
  }

  function mark(li, kind, msg, signer) {
    li.dataset.mark = kind
    const mk = li.querySelector('.mk')
    mk.firstElementChild.textContent = GLYPH[kind]
    mk.lastElementChild.textContent = WORD[kind]
    const m = li.querySelector('.msg')
    m.hidden = !msg
    m.textContent = msg || ''
    if (signer) li.querySelector('.who').textContent = signer
  }

  async function show(report, edit) {
    const has = (list, ledgerId, n) => list.filter((x) => (x.records || []).some((r) => r.ledgerId === ledgerId && r.n === n))
    const used = new Set(), marks = []
    const signer = (ledger) => { const l = report.ledgers[ledger]; return l ? `${l.station} · ${l.keyId.slice(0, 8)}` : '' }
    for (const f of report.files) {
      const problem = report.problems.find((p) => p.path === f.path && p.ledger === f.ledger)
      if (problem) used.add(problem)
      marks.push([rows.get(f.path), problem ? 'fail' : f.state === 'match' ? 'pass' : 'review', problem ? problem.message : f.state === 'match' ? '' : `${f.path}: ${f.state}`, signer(f.ledger)])
    }
    for (const s of report.steps) {
      const bad = has(report.problems, s.ledgerId, s.n), look = has(report.forReview, s.ledgerId, s.n)
      bad.concat(look).forEach((x) => used.add(x))
      const outs = s.outputs.filter((o) => o.state !== 'match')
      const kind = bad.length || outs.length ? 'fail' : look.length ? 'review' : 'pass'
      const msg = (bad[0] || look[0] || {}).message || (outs.length ? `${outs[0].path}: ${outs[0].state}` : '')
      marks.push([rows.get(`step:${s.label}:${s.n}`), kind, msg, signer(s.ledger)])
    }
    for (const [li] of marks) if (!li) throw new Error('The demo lab has a line the page does not list.')
    for (const [key, li] of rows) if (!marks.some((m) => m[0] === li)) marks.push([li, 'review', `${key}: not in the audit result`, ''])
    const c = report.counts
    const parts = [`${c.match} of ${c.sealed} files match`]
    if (c.changed) parts.push(`${c.changed} changed`)
    if (c.missing) parts.push(`${c.missing} missing`)
    parts.push(`${c.steps} agent ${c.steps === 1 ? 'step' : 'steps'}`)
    if (c.reviewItems) parts.push(`${c.reviewItems} for review`)
    const extra = [...report.problems, ...report.forReview].filter((x) => !used.has(x)).map((x) => x.message)
    if (edit) extra.unshift(`One reading changed: ${edit.well} in ${edit.path}, ${edit.before} to ${edit.after}, in a copy of the folder.`)
    const done = () => say(`${report.verdict.toUpperCase()} · exit ${EXIT[report.verdict]} · ${parts.join(' · ')}`, report.summary, extra, report.verdict)
    for (const li of rows.values()) { delete li.dataset.mark; li.querySelector('.mk').firstElementChild.textContent = '·' }
    // the margin marks line by line, as a reviewer ticks; with reduced motion, at once
    for (const [li, kind, msg, who] of marks) {
      mark(li, kind, msg, who)
      if (!reduce.matches) await new Promise((r) => setTimeout(r, 70))
    }
    done()
  }
}
