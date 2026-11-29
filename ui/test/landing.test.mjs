// The landing page (index.html, ui/landing.css, ui/landing.mjs), DESIGN.md "Landing page plan".
// 1. Static, always run: the ledger's lines and the reviewer's sample sentences are what core says of the demo lab (built
//    here with core and app/demo-agent.mjs, as the page's first click builds it), so nothing on the page is a made-up
//    result; the inline icons are ui/icons.svg's; the CSP allows nothing but the site itself and no inline code; the
//    landing page's six color tokens and type rules; the download's SHA-256 has its place (data-sha256-of).
// 2. In Chromium (Playwright; skipped when it is not installed, or with IQC_SKIP_BROWSER=1), the repo served over
//    http://127.0.0.1 by site/tools/serve.mjs: nothing of core loads before the click, the audit marks every line and
//    shows the verdict, "Change one reading" marks the changed line with core's message and exit 1, reduced motion, the
//    page without JavaScript, no request to another origin, no console error or CSP violation, axe with no violation, no
//    horizontal overflow from 320 to 1920 px, tap targets of 44 px on phones, nothing under 12 px, the weight of the page.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import * as IQC from '../../core/immutableqc.mjs'

const UI = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = resolve(UI, '..')
const HTML = readFileSync(join(ROOT, 'index.html'), 'utf8')
const text = (s) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const inner = (re) => { const m = HTML.match(re); assert.ok(m, `found ${re}`); return m[1] }

// a pool with the worker's behavior, on Node (as app/test/engine.test.mjs has it)
const nodePool = () => ({
  size: 2, failure: null,
  async verify(pub, items) { return IQC.verifyLinks(pub, items) },
  async hash(list) { const out = []; for (const x of list) out.push({ sha256: createHash('sha256').update(Buffer.from(await x.file.arrayBuffer())).digest('hex'), at: Date.now() }); return out },
})

test('landing: the ledger’s lines and the reviewer’s sentences are what core says of the demo lab', { timeout: 60000 }, async () => {
  const D = await import('../../app/demo-agent.mjs')
  const pool = nodePool(), lab = await D.build({ pool })
  const pass = (await D.audit(lab, { pool })).report, fail = (await D.audit(lab, { pool, edited: true })).report, review = (await D.audit(lab, { pool, cite: true })).report
  // the lines: files in the report's order, then the steps; the same kind, path and signer station as the page's static lines
  const lines = [...HTML.matchAll(/<li data-key="([^"]+)">[\s\S]*?<span class="kind">(\w+)<\/span><span class="what">([\s\S]*?)<\/span><span class="who">([^<]*)<\/span>/g)].map((m) => ({ key: m[1], kind: m[2], what: text(m[3]), who: m[4] }))
  const want = [...pass.files.map((f) => ({ key: f.path, kind: 'file', what: f.path, who: pass.ledgers[f.ledger].station })),
    ...pass.steps.map((s) => ({ key: `step:${s.label}:${s.n}`, kind: 'step', what: `${s.tool.split(',')[0]} → ${s.outputs[0].path}`, who: s.station }))]
  assert.deepEqual(lines, want)
  assert.deepEqual([...HTML.matchAll(/<span class="n">(\d+)<\/span>/g)].map((m) => +m[1]), want.map((_, i) => i + 1))
  assert.equal(pass.verdict, 'pass'); assert.equal(fail.verdict, 'fail'); assert.equal(review.verdict, 'review')
  // the sentences under "What a reviewer gets"
  const said = [...inner(/<ul class="verdicts">([\s\S]*?)<\/ul>/).matchAll(/<code>([^<]*)<\/code>/g)].map((m) => m[1])
  assert.deepEqual(said.slice(0, 3), [pass.summary, review.summary, fail.summary])
  const usage = spawnSync(process.execPath, [join(ROOT, 'download', 'iqc.mjs'), 'audit', './missing-lab'], { encoding: 'utf8', cwd: ROOT })
  assert.equal(usage.status, 2)
  assert.equal(said[3], (usage.stderr + usage.stdout).trim().replace(ROOT + '/', './'))
  // the exit codes the page names, and the one file the demo changes
  assert.match(HTML, /# exit 0 pass, 3 review, 1 fail, 2 usage or read error/)
  assert.equal(fail.problems.length, 1)
  assert.equal(fail.problems[0].path, D.DEMO.edit.path)
})

test('landing: the download’s SHA-256 has its place', () => {
  const m = HTML.match(/<code class="sha-hex" id="sha-dl" data-sha256-of="download\/iqc\.mjs">([^<]*)<\/code>/)
  assert.ok(m, 'one element with data-sha256-of="download/iqc.mjs", the hash as one text node')
  assert.match(m[1], /^[0-9a-f]{64}$/)
  assert.equal((HTML.match(/data-sha256-of=/g) || []).length, 1)
  assert.match(HTML, /href="download\/iqc\.mjs" download/)
  assert.ok(HTML.includes('node iqc.mjs watch "D:\\Results"'))
})

test('landing: the inline icons are ui/icons.svg’s symbols', () => {
  const sprite = readFileSync(join(UI, 'icons.svg'), 'utf8')
  const symbols = (s) => Object.fromEntries([...s.matchAll(/<symbol id="([\w-]+)"[\s\S]*?<\/symbol>/g)].map((m) => [m[1], m[0]]))
  const want = symbols(sprite), have = symbols(inner(/<svg class="sprite"[^>]*>([\s\S]*?)<\/svg>/))
  assert.ok(Object.keys(have).length >= 2)
  // the one difference: the mark's dot takes its color from a class, since the CSP allows no style attribute
  const norm = (s) => s.replace(' style="fill:var(--mark-dot,currentColor)"', ' class="mark-dot"')
  for (const [id, sym] of Object.entries(have)) assert.equal(sym, norm(want[id] || ''), id)
  for (const [, id] of HTML.matchAll(/<use href="#([\w-]+)"/g)) assert.ok(id in have, `#${id} is in the sprite`)
})

test('landing: the CSP allows the site itself only, no inline code, no connection; one h1; links resolve', () => {
  const csp = inner(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)
  assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'")
  assert.ok(HTML.indexOf('Content-Security-Policy') < HTML.search(/<link|<script/))
  assert.doesNotMatch(HTML, /<script(?![^>]*(?:\ssrc=|type="application\/ld\+json"))[^>]*>/, 'no inline script (the JSON-LD data block is not code)')
  assert.doesNotMatch(HTML, /<style[\s>]|\sstyle="/, 'no inline style')
  assert.doesNotMatch(HTML, /\son[a-z]+=/i, 'no inline event handler')
  assert.match(HTML, /<script type="module" src="ui\/landing\.mjs"><\/script>/)
  assert.equal((HTML.match(/<h1[\s>]/g) || []).length, 1)
  for (const [, id] of HTML.matchAll(/href="#([\w-]+)"/g)) assert.ok(HTML.includes(`id="${id}"`), `#${id} exists`)
  for (const [, u] of HTML.matchAll(/(?:href|src)="(?!#|https:\/\/)([^"]+)"/g)) assert.ok(existsSync(join(ROOT, u.replace(/[#?].*$/, ''), u.endsWith('/') ? 'index.html' : '')), `${u} exists`)
  const ids = [...HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
  assert.equal(new Set(ids).size, ids.length, 'no duplicate id')
  assert.equal((HTML.match(/intelligence explosion/g) || []).length, 1)
  const css = readFileSync(join(UI, 'landing.css'), 'utf8'), js = readFileSync(join(UI, 'landing.mjs'), 'utf8')
  assert.doesNotMatch(css, /@import|url\((?!\.\.\/fonts\/[\w-]+\.woff2\))/, 'landing.css loads nothing but the fonts')
  assert.doesNotMatch(js.replace(/\/\/[^\n]*/g, ''), /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB/)
  assert.deepEqual([...js.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]), [], 'no static import: core loads on the first click')
  assert.deepEqual([...js.matchAll(/import\('([^']+)'\)/g)].map((m) => m[1]), ['../app/engine.mjs', '../app/demo-agent.mjs'])
  // DESIGN.md: the six tokens, weights 400 and 500 only, no gradient or glow, no dvh, no Archivo C
  for (const [k, v] of Object.entries({ bg: '#060D14', ink: '#E6EEF5', muted: '#8FA3B5', pass: '#00D4AA', review: '#F2C46D', fail: '#FF8F80' })) assert.ok(css.includes(`--${k}:${v}`), `--${k}`)
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /gradient|box-shadow|text-shadow|dvh|Archivo|font-weight:\s*(?:300|600|700|900)|font:\s*(?:300|600|700|900)\b/i)
  assert.doesNotMatch(HTML, /archivo|theme\.css/i)
})


// ------------------------------------------------------------------------------------------------- in the browser
const require = createRequire(import.meta.url)
function load(name, paths) { for (const p of paths) { try { return require(p) } catch { /* next */ } } return null }
const pw = process.env.IQC_SKIP_BROWSER ? null : load('playwright', ['/opt/node22/lib/node_modules/playwright', join(ROOT, 'site', 'node_modules', 'playwright'), 'playwright'])
const AXE_PATH = join(ROOT, 'site', 'node_modules', 'axe-core', 'axe.min.js')

test('landing in Chromium', { skip: !pw && 'Playwright is not installed', timeout: 240000 }, async (t) => {
  const { serve } = await import(pathToFileURL(join(ROOT, 'site', 'tools', 'serve.mjs')).href)
  const srv = await serve(0, ROOT)
  const base = `http://127.0.0.1:${srv.port}/`
  const browser = await pw.chromium.launch()
  const problems = []
  async function open(w, h, opts = {}) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: opts.reduced ? 'reduce' : 'no-preference', javaScriptEnabled: opts.js !== false, bypassCSP: !!opts.axe })
    const p = await ctx.newPage()
    const where = `${w}×${h}${opts.reduced ? ' reduced' : ''}${opts.js === false ? ' no-js' : ''}`
    const urls = []
    p.on('console', (m) => { if (m.type() === 'error') problems.push(`${where}: console: ${m.text()}`) })
    p.on('pageerror', (e) => problems.push(`${where}: ${e}`))
    p.on('requestfailed', (r) => problems.push(`${where}: request failed ${r.url()}`))
    p.on('request', (r) => { urls.push(r.url().slice(base.length)); if (!r.url().startsWith(base)) problems.push(`${where}: request to another origin ${r.url()}`) })
    await p.addInitScript(() => {
      window.__csp = []
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`))
      const raf = window.requestAnimationFrame.bind(window)
      window.__raf = 0
      window.requestAnimationFrame = (f) => { window.__raf++; return raf(f) }
    })
    await p.goto(base + 'index.html', { waitUntil: 'load' })
    await p.evaluate(() => document.fonts.ready)
    return { ctx, p, where, urls }
  }
  const margin = (p) => p.evaluate(() => [...document.querySelectorAll('#ledger li')].map((li) => li.querySelector('.mk > [aria-hidden]').textContent))
  const verdict = (p) => p.evaluate(() => [...document.getElementById('verdict').children].map((c) => c.textContent).join(' '))
  const audited = (p, ok) => p.waitForFunction((ok) => !document.getElementById('demo').hasAttribute('aria-busy') && document.getElementById('verdict').dataset.verdict === ok, ok, { timeout: 30000 })

  try {
    await t.test('before the click nothing of core loads; the click audits the lab for real, then one changed reading fails', async () => {
      const { ctx, p, urls } = await open(1440, 900)
      assert.ok(!urls.some((u) => /^(core|app)\//.test(u)), `nothing of core or the app before the click: ${urls.join(' ')}`)
      assert.deepEqual(await margin(p), Array(7).fill('·'))
      assert.match(await verdict(p), /^Not audited yet\./)
      await p.click('#audit')
      await audited(p, 'pass')
      assert.ok(urls.some((u) => u === 'core/immutableqc.mjs') && urls.some((u) => u === 'app/demo-agent.mjs'), 'core and the demo lab load on the click')
      assert.deepEqual(await margin(p), Array(7).fill('✓'))
      assert.match(await verdict(p), /^PASS · exit 0 · 5 of 5 files match · 2 agent steps Pass: all 2 ledgers are intact/)
      assert.equal(await p.getAttribute('#verdict', 'aria-live'), 'polite')
      assert.match(await p.textContent('#ledger li:first-child .who'), /^bio-line-2 · [0-9a-f]{8}$/, 'the signer is the real key id')
      await p.click('#change')
      await audited(p, 'fail')
      assert.deepEqual(await margin(p), ['✗', '✓', '✓', '✓', '✓', '✓', '✓'])
      assert.match(await p.textContent('#ledger li:first-child .msg'), /^bio-line-2: run-1007\/plate-07\.csv changed since it was sealed in record 2\.$/)
      assert.match(await verdict(p), /^FAIL · exit 1 · 4 of 5 files match · 1 changed · 2 agent steps Fail: 1 file changed since it was sealed\./)
      await p.click('#audit')
      await audited(p, 'pass')
      assert.deepEqual(await margin(p), Array(7).fill('✓'), 'the original data audits clean again')
      assert.deepEqual(await p.evaluate(() => window.__csp), [])
      await ctx.close()
    })

    await t.test('keyboard: Tab reaches the buttons, Enter audits; reduced motion marks at once, with no animation frame', async () => {
      const { ctx, p } = await open(390, 844, { reduced: true })
      await p.focus('#audit')
      await p.keyboard.press('Enter')
      await audited(p, 'pass')
      assert.deepEqual(await margin(p), Array(7).fill('✓'))
      const r1 = await p.evaluate(() => window.__raf)
      await p.waitForTimeout(700)
      assert.equal((await p.evaluate(() => window.__raf)) - r1, 0, 'no animation frame at rest')
      assert.equal(await p.evaluate(() => document.getAnimations().length), 0)
      await p.focus('#change')
      await p.keyboard.press('Space')
      await audited(p, 'fail')
      await ctx.close()
    })

    await t.test('without JavaScript: the ledger, its sentence and the download read, with no button that does nothing', async () => {
      const { ctx, p } = await open(390, 844, { js: false })
      const s = await p.evaluate(() => ({ lines: document.querySelectorAll('#ledger li').length, v: document.getElementById('verdict').textContent, audit: !!document.getElementById('audit').getClientRects().length, change: !!document.getElementById('change').getClientRects().length, sha: document.querySelector('[data-sha256-of]').textContent, sw: document.documentElement.scrollWidth }))
      assert.equal(s.lines, 7)
      assert.match(s.v, /Not audited yet/)
      assert.equal(s.audit || s.change, false)
      assert.match(s.sha, /^[0-9a-f]{64}$/)
      assert.ok(s.sw <= 390)
      await ctx.close()
    })

    await t.test('no horizontal overflow from 320 to 1920 px (before and after the audit); tap targets of 44 px on phones; nothing under 12 px', async () => {
      for (const w of [320, 390, 768, 1024, 1440, 1920]) {
        const { ctx, p } = await open(w, 900, { reduced: true })
        for (const step of ['before', 'fail']) {
          if (step === 'fail') { await p.click('#change'); await audited(p, 'fail') }
          const o = await p.evaluate(() => {
            const vw = document.documentElement.clientWidth, out = []
            for (const el of document.querySelectorAll('body *')) {
              const r = el.getBoundingClientRect()
              if (r.width && (r.right > vw + 0.5 || r.left < -0.5) && !el.closest('.sprite,.skip,pre,.vh')) out.push(`${el.tagName.toLowerCase()}.${el.getAttribute('class') || ''} ${Math.round(r.left)}–${Math.round(r.right)}`)
            }
            return { sw: document.documentElement.scrollWidth, vw, out: out.slice(0, 4) }
          })
          assert.ok(o.sw <= o.vw && o.out.length === 0, `overflow at ${w} (${step}): ${o.sw} > ${o.vw} ${o.out.join(' | ')}`)
        }
        if (w <= 390) {
          const small = await p.evaluate(() => {
            const out = []
            for (const el of document.querySelectorAll('a[href], button, pre[tabindex]')) {
              if (el.closest('[hidden],.skip')) continue
              if (el.matches('pre')) continue
              const cs = getComputedStyle(el), r = el.getBoundingClientRect()
              if (cs.display === 'none' || cs.visibility === 'hidden' || (!r.width && !r.height)) continue
              // WCAG 2.5.8 exempts a link inline in a sentence
              if (el.tagName === 'A' && cs.display === 'inline' && /\S/.test((el.parentElement.textContent || '').replace(el.textContent, ''))) continue
              if (r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 24)}" ${Math.round(r.width)}×${Math.round(r.height)}`)
            }
            return out
          })
          assert.deepEqual(small, [], `tap targets under 44 px at ${w}`)
        }
        const min = await p.evaluate(() => {
          let m = 99, where = ''
          const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
          for (let n; (n = tw.nextNode());) {
            const el = n.parentElement
            if (!n.textContent.trim() || el.closest('.vh,.sprite,[hidden]') || !el.getClientRects().length) continue
            const f = parseFloat(getComputedStyle(el).fontSize)
            if (f < m) { m = f; where = n.textContent.trim().slice(0, 20) }
          }
          return { m, where }
        })
        assert.ok(min.m >= 12, `smallest text at ${w}: ${min.m}px "${min.where}"`)
        await ctx.close()
      }
    })

    await t.test('axe: no violation before the audit, after it, and after the changed reading, at 1440 and 390', { skip: !existsSync(AXE_PATH) && 'axe-core is not installed in site/node_modules' }, async () => {
      const AXE = readFileSync(AXE_PATH, 'utf8')
      for (const w of [1440, 390]) {
        const { ctx, p } = await open(w, 900, { reduced: true, axe: true })
        await p.addScriptTag({ content: AXE })
        const run = async (where) => assert.deepEqual(await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((x) => `${x.id} ×${x.nodes.length}: ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' ; ')}`)), [], `axe at ${w}, ${where}`)
        await run('before')
        await p.click('#audit'); await audited(p, 'pass'); await run('pass')
        await p.click('#change'); await audited(p, 'fail'); await run('fail')
        await ctx.close()
      }
    })

    await t.test('weight: under 150 KB without the fonts, one stylesheet, one script, three fonts', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const p = await ctx.newPage()
      const sizes = []
      p.on('response', async (r) => { try { sizes.push([r.url().slice(base.length), (await r.body()).length]) } catch { /* redirects have no body */ } })
      await p.goto(base + 'index.html', { waitUntil: 'networkidle' })
      const total = sizes.filter(([u]) => !/\.woff2$/.test(u)).reduce((a, [, n]) => a + n, 0)
      assert.ok(total < 150 * 1024, `${total} bytes without fonts: ${sizes.map(([u, n]) => `${u} ${n}`).join(', ')}`)
      assert.equal(sizes.filter(([u]) => /\.woff2$/.test(u)).length, 3)
      assert.ok(sizes.every(([u]) => !/\.(png|jpe?g|gif|webp|avif)$/.test(u) || u === 'favicon.svg'), 'no image')
      await ctx.close()
    })

    assert.deepEqual(problems, [], 'no console error, no failed request, no request to another origin')
  } finally {
    await browser.close()
    await srv.close()
  }
})
