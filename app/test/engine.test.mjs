// app/engine.mjs on Node (no browser): reading a dropped folder (fake FileSystemEntry trees, readEntries in batches),
// <input webkitdirectory> lists, finding the ledger, the paths an audit reads, and the whole seal and audit pipeline
// with a pool that hashes with node:crypto and checks signatures with core's verifyLinks (the worker's own code path).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import * as IQC from '../../core/immutableqc.mjs'
import { SHA256, SHA256_EDITED, EDIT, FILES, FOLDER } from '../../ui/sample-data.mjs'
import { locate, listInput, listEntries, entriesOfDrop, prepareFiles, prepareFilesSliced, ledgerHeaderProblem, runAudit, runSeal, DemoKeys, AppError, Canceled, TOOL, MAX_FILES, yieldNow } from '../engine.mjs'
import { runAuditMany, signReview } from '../many.mjs'
import * as DA from '../demo-agent.mjs'
const { demoListing } = DA

const T = { timeout: 30000 } // every test is bounded: a hang fails the test instead of the run
const file = (name, text = name, extra = {}) => Object.assign(new File([text], name.split('/').pop()), extra)
const sha = async (f) => createHash('sha256').update(Buffer.from(await f.arrayBuffer())).digest('hex')

// a pool with the worker's behavior, on Node
const nodePool = () => ({
  size: 2, failure: null, calls: { hash: 0, verify: 0 },
  async verify(pub, items) { this.calls.verify++; return IQC.verifyLinks(pub, items) },
  async hash(list, { onTick } = {}) {
    this.calls.hash++
    const out = []
    let bytes = 0
    for (const x of list) {
      try { out.push({ sha256: await sha(x.file), at: Date.now() }) } catch (e) { out.push({ error: String(e) }) }
      bytes += x.size
      if (onTick) onTick({ files: out.length, bytes, cur: null })
    }
    return out
  },
})

// fake FileSystemEntry trees: a folder's reader returns at most 100 entries per readEntries call, as Chrome does
function dirEntry(name, children) {
  return {
    name, isDirectory: true, isFile: false,
    createReader() { let at = 0; return { readEntries(ok) { const b = children.slice(at, at + 100); at += b.length; setTimeout(() => ok(b), 0) } } },
  }
}
function fileEntry(name, text, { fail = false } = {}) {
  return { name, isDirectory: false, isFile: true, file(ok, ko) { setTimeout(() => (fail ? ko(Object.assign(new Error('gone'), { name: 'NotFoundError' })) : ok(new File([text], name))), 0) } }
}

test('constants: the tool name and the limits', T, () => {
  assert.equal(TOOL, `immutableqc-app/${IQC.VERSION}`)
  assert.equal(MAX_FILES, 1000000)
})

// The stall of `node --test app/test` (2026-10-13): yieldNow listened on a MessageChannel, and on Node a port with a
// listener holds the event loop open, so every process that had yielded once never exited. A process that imports the
// engine and yields must end by itself.
test('yieldNow: lets the page draw, and leaves nothing behind that keeps a Node process running', T, async () => {
  let n = 0
  await Promise.all([yieldNow().then(() => n++), yieldNow().then(() => n++)])
  assert.equal(n, 2)
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const code = `const m = await import(${JSON.stringify(new URL('../engine.mjs', import.meta.url).href)}); await m.yieldNow(); await m.yieldNow(); console.log('yielded')`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 20000 })
  assert.equal(r.error && r.error.code, undefined, 'the process did not exit by itself within 20 s')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.trim(), 'yielded')
})

test('listEntries: a dropped folder is walked whole, every batch of readEntries, folders inside folders', T, async () => {
  const many = Array.from({ length: 250 }, (_, i) => fileEntry(`f${String(i).padStart(3, '0')}.csv`, `v${i}`))
  const root = dirEntry('bio-line-2', [dirEntry('run-1', many), dirEntry('ImmutableQC', [fileEntry('ledger.jsonl', '{}\n')]), fileEntry('top.txt', 't'), dirEntry('empty', []), dirEntry('a', [dirEntry('b', [fileEntry('deep.bin', 'd')])])])
  const seen = []
  const l = await listEntries({ entries: [root], loose: [] }, { onProgress: (x) => seen.push(x.listed) })
  assert.equal(l.root, 'bio-line-2')
  assert.equal(l.items.length, 253)
  assert.ok(l.items.some((x) => x.raw === 'run-1/f249.csv') && l.items.some((x) => x.raw === 'a/b/deep.bin') && l.items.some((x) => x.raw === 'ImmutableQC/ledger.jsonl'))
  assert.deepEqual(l.items.map((x) => x.raw), [...l.items.map((x) => x.raw)].sort())
  assert.equal(await l.items.find((x) => x.raw === 'run-1/f007.csv').file.text(), 'v7')
  assert.deepEqual(l.errors, [])
})

test('listEntries: several dropped items have no root; a file that cannot be opened is kept as unreadable', T, async () => {
  const l = await listEntries({ entries: [dirEntry('ImmutableQC', [fileEntry('ledger.jsonl', 'x')]), fileEntry('a.csv', 'a'), fileEntry('b.csv', 'b', { fail: true })], loose: [] })
  assert.equal(l.root, null)
  assert.deepEqual(l.items.map((x) => x.raw), ['ImmutableQC/ledger.jsonl', 'a.csv', 'b.csv'])
  const b = l.items.find((x) => x.raw === 'b.csv')
  assert.equal(b.file, null)
  assert.match(b.error, /gone/)
})

test('listEntries: a folder too large for a tab, and a canceled listing, stop with a reason', T, async () => {
  const root = dirEntry('big', Array.from({ length: 30 }, (_, i) => fileEntry(`${i}.txt`, 'x')))
  await assert.rejects(listEntries({ entries: [root] }, { max: 10 }), (e) => e instanceof AppError && e.code === 'too-many' && /too large for a browser tab/.test(e.title) && /node iqc\.mjs audit/.test(e.message))
  const ctl = new AbortController()
  ctl.abort()
  await assert.rejects(listEntries({ entries: [root] }, { signal: ctl.signal }), (e) => e instanceof Canceled)
})

test('entriesOfDrop: entries from webkitGetAsEntry, plain files when there is no entry', T, () => {
  const e = { name: 'x', isDirectory: true }
  const f = file('loose.csv')
  const got = entriesOfDrop({ items: [{ kind: 'file', webkitGetAsEntry: () => e }, { kind: 'file', webkitGetAsEntry: () => null, getAsFile: () => f }, { kind: 'string' }] })
  assert.deepEqual(got.entries, [e])
  assert.deepEqual(got.loose, [f])
  assert.deepEqual(entriesOfDrop({ items: [], files: [f] }).loose, [f])
})

test('listInput: the chosen folder is the root; paths are relative to it', T, () => {
  const l = listInput([file('x', 'a', { webkitRelativePath: 'bio-line-2/run-1007/b.csv' }), file('y', 'b', { webkitRelativePath: 'bio-line-2/ImmutableQC/ledger.jsonl' })])
  assert.equal(l.root, 'bio-line-2')
  assert.deepEqual(l.items.map((x) => x.raw), ['ImmutableQC/ledger.jsonl', 'run-1007/b.csv'])
  const flat = listInput([file('a.jsonl')])
  assert.equal(flat.root, null)
  assert.equal(flat.items[0].raw, 'a.jsonl')
  assert.throws(() => listInput([file('a'), file('b'), file('c')], { max: 2 }), (e) => e.code === 'too-many')
})

test('locate: the ledger at the top, one folder down, alone, in its own folder, missing, or a lab of several ledgers', T, () => {
  const L = (raws, root = 'top') => ({ root, items: raws.map((raw) => ({ raw, file: file(raw) })), errors: [] })
  let r = locate(L(['ImmutableQC/ledger.jsonl', 'a.csv', 'ImmutableQC/README.txt']))
  assert.equal(r.kind, 'folder')
  assert.equal(r.ledger.raw, 'ImmutableQC/ledger.jsonl')
  assert.deepEqual(r.files.map((x) => x.raw), ['a.csv', 'ImmutableQC/README.txt'])
  r = locate(L(['bio-line-2/ImmutableQC/ledger.jsonl', 'bio-line-2/run/a.csv', 'notes.txt'], 'parent'))
  assert.equal(r.kind, 'folder')
  assert.equal(r.root, 'bio-line-2')
  assert.equal(r.parent, 'parent')
  assert.deepEqual(r.files.map((x) => x.raw), ['run/a.csv'])
  assert.equal(locate(L(['ledger.jsonl'], null)).kind, 'ledger-only')
  r = locate(L(['ledger.jsonl', 'README.txt'], 'ImmutableQC'))
  assert.equal(r.kind, 'ledger-only')
  assert.equal(r.why, 'ledger-folder')
  assert.equal(locate(L(['a.csv', 'b/c.csv'])).kind, 'no-ledger')
  assert.equal(locate(L(['a/ImmutableQC/ledger.jsonl', 'a/ImmutableQC/x/ledger.jsonl'])).kind, 'folder')
  // several ledgers (core's discoverLedgers): a lab, audited whole; so is a ledger deeper down, and a reviewer ledger
  r = locate(L(['a/ImmutableQC/ledger.jsonl', 'a/x.csv', 'b/ImmutableQC/ledger.jsonl', 'reviews/j.ledger.jsonl']))
  assert.equal(r.kind, 'lab')
  assert.deepEqual(r.found.map((d) => [d.ledgerPath, d.root, d.item.raw]), [['a/ImmutableQC/ledger.jsonl', 'a', 'a/ImmutableQC/ledger.jsonl'], ['b/ImmutableQC/ledger.jsonl', 'b', 'b/ImmutableQC/ledger.jsonl'], ['reviews/j.ledger.jsonl', null, 'reviews/j.ledger.jsonl']])
  r = locate(L(['ImmutableQC/ledger.jsonl', 'a.csv', 'sub/ImmutableQC/ledger.jsonl']))
  assert.equal(r.kind, 'lab')
  assert.deepEqual(r.found.map((d) => [d.root, d.nested]), [['', ['sub']], ['sub', []]])
  assert.equal(locate(L(['x/y/ImmutableQC/ledger.jsonl', 'x/y/a.csv'])).kind, 'lab')
  assert.equal(locate(L(['ImmutableQC/ledger.jsonl', 'a.csv', 'me.ledger.jsonl'])).kind, 'lab')
  assert.throws(() => locate({ root: 'x', items: [], errors: [] }), (e) => e.code === 'empty' && e.title === 'The folder is empty')
})

test('prepareFiles: encoded paths, without what is never data and system files (unless sealed), each path once; NFC twins are read from neither', T, () => {
  const items = ['a 50%.csv', 'ImmutableQC/agent.lock', 'run/.DS_Store', 'run/x.tmp', 'Thumbs.db', 'caf\u00e9.txt', 'cafe\u0301.txt', 'sub/ImmutableQC/kept.txt', 'Sub/immutableqc/other.txt', 'reviews/a.ledger.jsonl'].map((raw) => ({ raw, file: file(raw) }))
  const { list, skipped } = prepareFiles(items, new Map([['run/x.tmp', {}]]))
  // (an ImmutableQC folder at any depth and any case, and any *.ledger.jsonl, are never data: core's isNeverDataPath)
  assert.deepEqual(list.map((x) => x.path), ['a 50%25.csv', 'run/x.tmp', 'caf\u00e9.txt'])
  assert.equal(skipped.length, 0)
  // INT-2: the two spellings of one name are not read at all: the path is listed with no file, so core counts it "not checked"
  const twin = list[2]
  assert.equal(twin.file, null)
  assert.match(twin.error, /same name/)
  const un = prepareFiles([{ raw: 'gone.csv', file: null, error: 'NotFoundError: gone' }]).list[0]
  assert.equal(un.file, null)
  assert.match(un.error, /gone/)
})
test('ledgerHeaderProblem: a ledger header passes; anything else says why', T, () => {
  assert.equal(ledgerHeaderProblem(new TextEncoder().encode('{"format":"immutableqc-ledger","version":1}\n{"n":1}\n')), null)
  assert.match(ledgerHeaderProblem(new Uint8Array()), /empty/)
  assert.match(ledgerHeaderProblem(new TextEncoder().encode('well,abs_450\nA01,0.482\n')), /not a JSON object/)
  assert.match(ledgerHeaderProblem(new TextEncoder().encode('{"run":"run-1007"}\n')), /not an Immutable QC ledger header/)
  assert.match(ledgerHeaderProblem(new Uint8Array([0xff, 0xfe, 0x00, 0x0a])), /not text/)
})

test('demoListing: the sample folder, and the copy with one value changed, hash to the published fingerprints', T, async () => {
  const a = demoListing()
  assert.equal(a.root, FOLDER)
  assert.deepEqual(a.items.map((x) => x.raw), FILES.map((f) => f.path))
  for (const it of a.items) assert.equal(await sha(it.file), SHA256[it.raw], it.raw)
  const b = demoListing({ edited: true, ledgerText: 'x\n' })
  for (const it of b.items) if (it.raw !== IQC.LEDGER_PATH) assert.equal(await sha(it.file), SHA256_EDITED[it.raw], it.raw)
  const p07 = await b.items.find((x) => x.raw === EDIT.path).file.text()
  assert.equal(p07.split('\n')[1], `${EDIT.well},${EDIT.after}`)
  assert.ok(b.items.some((x) => x.raw === IQC.LEDGER_PATH))
})

test('seal and audit: the demo pipeline end to end (seal, pass, change one value, fail on plate-07.csv)', T, async () => {
  const pool = nodePool(), keys = new DemoKeys()
  const steps = []
  const sealed = await runSeal(locate(demoListing()), { station: 'bio-line-2', pool, keys, onProgress: (p) => steps.push(p.stage) })
  assert.equal(sealed.appended, false)
  assert.equal(sealed.mode, 'first')
  assert.equal(sealed.report.verdict, 'pass')
  assert.deepEqual(sealed.records.map((r) => r.f.event), ['scan', 'existing', 'existing', 'existing', 'existing', 'existing'])
  assert.equal(sealed.header.ctx.agent, TOOL)
  assert.equal(sealed.records[0].f.agent, TOOL)
  assert.ok(steps.includes('hash') && steps.includes('sign'))
  const v = await IQC.verifyLedger(sealed.text)
  assert.equal(v.ok, true)
  assert.equal(v.keyId, keys.k.keyId)
  for (const r of sealed.records.slice(1)) assert.equal(r.f.sha256, SHA256[r.f.path])
  assert.equal(keys.k.privateKey.extractable, false)

  const pass = await runAudit(locate(demoListing({ ledgerText: sealed.text })), { pool })
  assert.equal(pass.report.verdict, 'pass')
  assert.equal(pass.report.counts.match, 5)
  assert.equal(pass.report.method.where, 'in a browser')
  assert.equal(pass.report.method.tool, TOOL)
  assert.deepEqual(pass.report.ledger.head, v.head)

  const fail = await runAudit(locate(demoListing({ edited: true, ledgerText: sealed.text })), { pool })
  assert.equal(fail.report.verdict, 'fail')
  assert.deepEqual(fail.report.problems.map((p) => [p.code, p.path]), [['changed', EDIT.path]])
  const row = fail.report.files.find((f) => f.path === EDIT.path)
  assert.equal(row.present.sha256, EDIT.sha256After)
  assert.equal(row.sealed.sha256, EDIT.sha256Before)

  // expectations: the head pinned now passes; another head or key fails
  const head = IQC.formatHead(v.head)
  assert.equal((await runAudit(locate(demoListing({ ledgerText: sealed.text })), { pool, expectHead: head, expectKeyId: v.keyId })).report.verdict, 'pass')
  const other = await runAudit(locate(demoListing({ ledgerText: sealed.text })), { pool, expectHead: `${v.head.n}:${'0'.repeat(64)}`, expectKeyId: '0123456789abcdef' })
  assert.deepEqual(other.report.problems.map((p) => p.code).sort(), ['expect-head', 'expect-key'])
})

test('seal: appending to a ledger whose key the browser holds, refusing one it does not, never extending a broken one', T, async () => {
  const pool = nodePool(), keys = new DemoKeys()
  const first = await runSeal(locate(demoListing()), { station: 'Browser', pool, keys })
  // the copy with one value changed, sealed again with the same key: a scan and the change
  const again = await runSeal(locate(demoListing({ edited: true, ledgerText: first.text })), { station: 'Browser', pool, keys })
  assert.equal(again.appended, true)
  assert.equal(again.mode, 'unwatched')
  assert.ok(again.text.startsWith(first.text))
  assert.deepEqual(again.records.map((r) => [r.n, r.f.event, r.f.path || null]), [[7, 'scan', null], [8, 'changed-unwatched', EDIT.path]])
  assert.deepEqual(again.counts, { new: 0, changed: 1, removed: 0 })
  assert.equal(again.report.verdict, 'review', 'every file matches; the change is recorded, so the check is a review')
  assert.equal(again.report.counts.match, 5)
  assert.equal((await IQC.verifyLedger(again.text)).ok, true)
  // nothing changed: only a scan record
  const same = await runSeal(locate(demoListing({ edited: true, ledgerText: again.text })), { station: 'Browser', pool, keys })
  assert.deepEqual(same.records.map((r) => r.f.event), ['scan'])
  // a key this browser does not hold
  await assert.rejects(runSeal(locate(demoListing({ ledgerText: first.text })), { pool, keys: new DemoKeys() }), (e) => e.code === 'seal-foreign' && e.action === 'audit' && e.message.includes(first.key.keyId))
  // a broken ledger
  const broken = first.text.replace('"existing"}', '"existing"} ')
  await assert.rejects(runSeal(locate(demoListing({ ledgerText: broken })), { pool, keys }), (e) => e.code === 'seal-broken')
  // a ledger alone cannot be sealed; nor can a bad station name
  await assert.rejects(runSeal({ kind: 'ledger-only', root: null, ledger: { raw: 'ledger.jsonl', file: file('ledger.jsonl', first.text) } }, { pool, keys }), (e) => e.code === 'seal-ledger-only')
  await assert.rejects(runSeal(locate(demoListing()), { pool, keys, station: 'a|b' }), (e) => e.code === 'station')
})

test('audit: a chosen file that is not a ledger, an unreadable ledger, a file that cannot be opened, a ledger alone', T, async () => {
  const pool = nodePool()
  const items = demoListing().items
  await assert.rejects(runAudit({ kind: 'folder', root: 'x', ledger: { raw: 'run.json', file: items[3].file }, files: items }, { pool, chosen: true }), (e) => e.code === 'not-ledger' && /run\.json: its first line/.test(e.message))
  await assert.rejects(runAudit({ kind: 'folder', root: 'x', ledger: { raw: IQC.LEDGER_PATH, file: null, error: 'NotReadableError' }, files: [] }, { pool }), (e) => e.code === 'ledger-unreadable')
  const sealed = await runSeal(locate(demoListing()), { pool, keys: new DemoKeys(), station: 'Browser' })
  const listing = demoListing({ ledgerText: sealed.text })
  listing.items = listing.items.map((x) => (x.raw === 'run-1007/run.json' ? { raw: x.raw, file: null, error: 'NotReadableError: busy' } : x))
  const res = await runAudit(locate(listing), { pool })
  // INT-2 (R1): a sealed file that could not be read is never a pass; it is a review item, not a note
  assert.equal(res.report.verdict, 'review')
  assert.equal(res.report.files.find((f) => f.path === 'run-1007/run.json').state, 'not checked')
  assert.deepEqual(res.unreadable.map((u) => u.path), ['run-1007/run.json'])
  assert.ok(res.report.forReview.some((g) => g.code === 'not-checked'))
  assert.ok(!res.report.notes.some((n) => n.code === 'not-checked'))
  // INT-1 (R1): a ledger alone seals files nobody checked against a folder: a review item, never a pass
  const only = await runAudit({ kind: 'ledger-only', root: null, ledger: { raw: 'ledger.jsonl', file: file('ledger.jsonl', sealed.text) } }, { pool })
  assert.equal(only.report.verdict, 'review')
  assert.equal(only.report.filesChecked, false)
  assert.ok(only.report.forReview.some((g) => g.code === 'files-not-checked'))
})

test('INT-1: a ledger renamed to *.ledger.jsonl is not a pass: the files it seals were not checked against a folder (review)', T, async () => {
  const pool = nodePool()
  const sealed = await runSeal(locate(demoListing()), { pool, keys: new DemoKeys(), station: 'Browser' })
  const edited = demoListing({ edited: true })
  const items = [...edited.items, { raw: 'ImmutableQC/station.ledger.jsonl', file: file('station.ledger.jsonl', sealed.text) }]
  const located = locate({ root: 'renamed', errors: [], items })
  assert.equal(located.kind, 'lab')
  const res = await runAuditMany(located, { pool })
  assert.equal(res.report.verdict, 'review')
  assert.ok(res.report.forReview.some((g) => g.code === 'files-not-checked'))
  assert.doesNotMatch(res.report.summary, /intact and .* match/i)
  assert.equal(res.report.counts.match, 0)
  // under its own name, in place, the same edit is a fail
  const inPlace = await runAudit(locate(demoListing({ edited: true, ledgerText: sealed.text })), { pool })
  assert.equal(inPlace.report.verdict, 'fail')
})

test('INT-2: two names that are one once written in NFC: neither is read, the sealed path is not checked, the audit is a review', T, async () => {
  const pool = nodePool()
  const one = [{ raw: 'caf\u00e9.csv', file: file('caf\u00e9.csv', 'original') }, { raw: 'other.csv', file: file('other.csv', 'other') }]
  const sealed = await runSeal(locate({ root: 'twin', errors: [], items: one }), { pool, keys: new DemoKeys(), station: 'Browser' })
  // the sealed file edited, and the original bytes kept under the NFD spelling of the same name: before, the decoy won
  const items = [{ raw: 'caf\u00e9.csv', file: file('caf\u00e9.csv', 'EDITED') }, { raw: 'cafe\u0301.csv', file: file('cafe\u0301.csv', 'original') }, one[1], { raw: IQC.LEDGER_PATH, file: file('ledger.jsonl', sealed.text) }]
  const res = await runAudit(locate({ root: 'twin', errors: [], items }), { pool })
  assert.equal(res.report.verdict, 'review')
  assert.equal(res.report.files.find((f) => f.path === 'caf\u00e9.csv').state, 'not checked')
  assert.equal(res.report.counts.match, 1)
  assert.ok(res.report.forReview.some((g) => g.code === 'not-checked'))
  assert.match(res.report.summary, /not checked|could not be checked/)
  assert.deepEqual(res.unreadable.map((u) => u.path), ['caf\u00e9.csv'])
  // a long list is prepared in slices: the twins are found across slices too
  const many = Array.from({ length: 4600 }, (_, i) => ({ raw: `f${i}.txt`, file: file(`f${i}.txt`, 'x') }))
  many[0] = { raw: 'caf\u00e9.txt', file: file('x') }
  many[4500] = { raw: 'cafe\u0301.txt', file: file('y') }
  const sliced = await prepareFilesSliced(many, new Map())
  assert.equal(sliced.list.length, 4599)
  assert.equal(sliced.list.find((x) => x.path === 'caf\u00e9.txt').file, null)
})

test('audit: the core fixtures give the expected verdicts through the app pipeline', T, async () => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs')
  const { join, relative } = await import('node:path')
  const FX = new URL('../../core/test/fixtures/', import.meta.url).pathname
  const expected = JSON.parse(readFileSync(join(FX, 'expected.json'), 'utf8'))
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
  for (const [name, want] of Object.entries(expected.variants)) {
    const dir = join(FX, want.folder)
    const listing = { root: want.folder, errors: [], items: walk(dir).map((p) => ({ raw: relative(dir, p).split('\\').join('/'), file: new File([readFileSync(p)], p.split('/').pop()) })) }
    const res = await runAudit(locate(listing), { pool: nodePool() })
    assert.equal(res.report.verdict, want.verdict, name)
    assert.deepEqual(res.report.ledger.head, want.head, name)
    assert.equal(res.report.ledger.keyId, want.keyId, name)
    assert.deepEqual(Object.fromEntries(res.report.files.map((f) => [f.path, f.state])), Object.fromEntries(Object.entries(want.files).map(([p, f]) => [p, f.state])), name)
    assert.deepEqual(res.report.problems.filter((p) => p.line).map((p) => ({ line: p.line, code: p.code })), want.problems, name)
  }
})

// ------------------------------------------------------------------------------------------------ a lab (addendum E)
const walkDir = async (dir) => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs')
  const { join, relative } = await import('node:path')
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
  return walk(dir).map((p) => ({ raw: relative(dir, p).split('\\').join('/'), file: new File([readFileSync(p)], p.split('/').pop()) })).sort((a, b) => (a.raw < b.raw ? -1 : 1))
}
const FXL = new URL('../../core/test/fixtures/', import.meta.url).pathname

test('runAuditMany: the lab fixture through the app pipeline gives core\'s expected verdict, ledgers, steps and trace', T, async () => {
  const { readFileSync } = await import('node:fs')
  const want = JSON.parse(readFileSync(FXL + 'expected-lab.json', 'utf8'))
  const located = locate({ root: 'lab', errors: [], items: await walkDir(FXL + 'lab') })
  assert.equal(located.kind, 'lab')
  assert.deepEqual(located.found.map((d) => ({ ledgerPath: d.ledgerPath, root: d.root })), want.discovered.map((d) => ({ ledgerPath: d.ledgerPath, root: d.root })))
  const seen = new Set()
  const res = await runAuditMany(located, { pool: nodePool(), onProgress: (p) => seen.add(p.stage) })
  const r = res.report
  assert.ok(seen.has('ledger') && seen.has('hash') && seen.has('audit'))
  assert.equal(r.kind, 'many')
  assert.equal(r.verdict, want.verdict)
  assert.equal(r.summary, want.summary)
  assert.deepEqual(r.problems.map((p) => p.code), want.problems)
  assert.deepEqual(r.forReview.map((g) => g.code), want.forReview)
  assert.deepEqual(r.ledgers.map((L) => [L.ledgerPath, L.role, L.keyId, IQC.formatHead(L.head), L.verdict]), want.ledgers.map((L) => [L.ledgerPath, L.role, L.keyId, L.head, L.verdict]))
  assert.deepEqual(r.steps.map((s) => s.review.state), want.steps.map((s) => s.review))
  assert.deepEqual(r.steps.map((s) => s.lineage.sentence), want.steps.map((s) => s.lineage))
  assert.deepEqual(r.steps.map((s) => s.inputs.map((x) => `${x.state} ${x.path}`)), want.steps.map((s) => s.inputs))
  assert.deepEqual(r.steps.map((s) => s.outputs.map((x) => `${x.state} ${x.path}`)), want.steps.map((s) => s.outputs))
  assert.equal(r.method.where, 'in a browser')
  assert.equal(r.method.tool, TOOL)
  assert.equal(res.entries.length, want.discovered.length)
  // the same lab without its reviewer ledger: the steps await review (a note), and an output changed fails
  const items = (await walkDir(FXL + 'lab')).filter((x) => !x.raw.startsWith('reviews/'))
  const bare = (await runAuditMany(locate({ root: 'lab', errors: [], items }), { pool: nodePool() })).report
  assert.ok(bare.steps.every((s) => s.review.state === 'awaiting review'))
  assert.ok(bare.notes.some((n) => n.code === 'awaiting-review'))
  const changed = items.map((x) => (x.raw === 'agent-workspace/analysis/ic50.csv' ? { raw: x.raw, file: new File(['plate,ic50\nplate-07,9.99\n'], 'ic50.csv') } : x))
  const failed = (await runAuditMany(locate({ root: 'lab', errors: [], items: changed }), { pool: nodePool() })).report
  assert.equal(failed.verdict, 'fail')
  assert.ok(failed.problems.some((p) => p.code === 'output-changed'))
  // expectations go to auditMany: a head that matches one ledger passes; an unknown key id fails
  const head = `${want.ledgers[1].ledgerId} ${want.ledgers[1].head}`
  const pinned = (await runAuditMany(located, { pool: nodePool(), expectHeads: [head], expectKeyIds: ['0123456789abcdef'] })).report
  assert.equal(pinned.expectations.heads[0].ok, true)
  // (with several ledgers, each one signed by a key that is not listed is a problem too: R3)
  assert.deepEqual(pinned.problems.map((p) => p.code), ['expect-key', 'unexpected-key', 'unexpected-key', 'unexpected-key', 'unexpected-key'])
  // station keys and reviewer keys reach auditMany (R4, R6): the listed instrument key measures, another key does not
  const ids = want.ledgers.map((L) => L.keyId)
  const keyed = (await runAuditMany(located, { pool: nodePool(), stationKeys: [ids[1], ids[2]], reviewerKeys: [ids[3]] })).report
  assert.equal(keyed.verdict, 'pass')
  assert.ok(!keyed.notes.some((n) => n.code === 'station-keys-not-listed' || n.code === 'reviewer-keys-not-listed'))
  const agentOnly = (await runAuditMany(located, { pool: nodePool(), stationKeys: [ids[0]] })).report
  assert.equal(agentOnly.verdict, 'review', 'the agent key is not a station: nothing it lists is measured')
  assert.ok(agentOnly.forReview.some((g) => g.code === 'untraced-input'))
  assert.ok(agentOnly.problems.some((p) => p.code === 'station-key-not-found') === false)
  const notFound = (await runAuditMany(located, { pool: nodePool(), stationKeys: ['0123456789abcdef'] })).report
  assert.ok(notFound.problems.some((p) => p.code === 'station-key-not-found'))
  await assert.rejects(runAuditMany(located, { pool: nodePool(), stationKeys: ['nope'] }), /key id, 16 hex/)
})

test('signReview: a review record signed with a browser key, on a new reviewer ledger then appended; the re-audit counts it', T, async () => {
  const items = (await walkDir(FXL + 'lab')).filter((x) => !x.raw.startsWith('reviews/'))
  const res = await runAuditMany(locate({ root: 'lab', errors: [], items }), { pool: nodePool() })
  const key = await new DemoKeys().current()
  const [s1, s2, s3] = res.report.steps
  const one = await signReview({ key, reviewer: 'A. Reviewer', subjects: [s1, s2].map((s) => ({ ledgerId: s.ledgerId, n: s.n, h: s.h })), decision: 'approved', note: 'Fit checked.' })
  assert.equal(one.verified.ok, true)
  assert.equal(one.verified.keyId, key.keyId)
  assert.equal(one.verified.records[0].kind, 'review')
  assert.equal(one.verified.records[0].f.reviewer, 'A. Reviewer')
  const two = await signReview({ key, prior: one, reviewer: 'A. Reviewer', subjects: [{ ledgerId: s3.ledgerId, n: s3.n, h: s3.h }], decision: 'question' })
  assert.ok(two.text.startsWith(one.text))
  assert.equal(two.verified.recordCount, 2)
  const stationKeys = res.report.ledgers.filter((L) => L.role === 'measured').map((L) => L.keyId)
  const r = IQC.auditMany([...res.entries, { verified: two.verified, root: null, files: null, ledgerPath: 'a-reviewer.ledger.jsonl' }], { where: 'browser', stationKeys })
  assert.deepEqual(r.steps.map((s) => s.review.state), ['approved', 'approved', 'question'])
  assert.equal(r.verdict, 'review')
  assert.deepEqual(r.forReview.map((g) => g.code), ['review-question'])
  assert.equal(r.ledgers[r.ledgers.length - 1].role, 'reviewer')
  await assert.rejects(signReview({ key, reviewer: 'a|b', subjects: [{ ledgerId: s1.ledgerId, n: s1.n, h: s1.h }], decision: 'approved' }), /reviewer/i)
})

test('runAudit: a single ledger with agent steps is traced with auditMany; a plain one keeps the one-ledger report (parity with iqc audit)', T, async () => {
  const items = await walkDir(FXL + 'lab/agent-workspace')
  const res = await runAudit(locate({ root: 'agent-workspace', errors: [], items }), { pool: nodePool() })
  assert.equal(res.report.kind, 'many')
  assert.equal(res.report.counts.steps, 3)
  assert.ok(!res.report.files.some((f) => f.state === 'not sealed'), 'step outputs are not "not sealed" files')
  const plain = await runAudit(locate({ root: 'bio-line-2', errors: [], items: await walkDir(FXL + 'lab/bio-line-2') }), { pool: nodePool() })
  assert.equal(plain.report.kind, undefined)
  assert.equal(plain.report.verdict, 'pass')
  assert.equal(plain.entries.length, 1)
  // a pin file or several heads send even a plain ledger to auditMany
  const pinned = await runAudit(locate({ root: 'bio-line-2', errors: [], items: await walkDir(FXL + 'lab/bio-line-2') }), { pool: nodePool(), many: true, pinLines: 'immutableqc-head 0123456789abcdef0123456789abcdef 1:' + '0'.repeat(64) + ' 2026-10-01T00:00:00.000Z' })
  assert.equal(pinned.report.kind, 'many')
  // R3: a pin whose ledger is not among the audited ones is a problem (the ledger was deleted or started over)
  assert.equal(pinned.report.verdict, 'fail')
  assert.ok(pinned.report.problems.some((p) => p.code === 'pin-ledger-missing'))
})

test('demo lab: the instrument folder sealed, the analysis agent run in the page (deterministic), pass; cite: review; edit: fail; sign-off: approved', T, async () => {
  const pool = nodePool()
  // the analysis is deterministic: the same bytes every time, from plate-07.csv
  const plate = new TextDecoder().decode(FILES.find((f) => f.path === EDIT.path).bytes)
  const n1 = DA.normalize(plate)
  assert.equal(n1, DA.normalize(plate))
  assert.equal(n1.split('\n').length, 98)
  assert.match(n1, /^well,abs_450,normalized\nA01,0\.482,0\.\d{4}\n/)
  assert.match(DA.ic50(n1), /^plate,ic50_um,columns_mean\nplate-07,(?:\d+\.\d{3}|not reached),/)
  const lab = await DA.build({ pool })
  assert.notEqual(lab.keys.instrument.keyId, lab.keys.agent.keyId, 'the agent signs with its own key')
  let r = (await DA.audit(lab, { pool })).report
  assert.equal(r.verdict, 'pass')
  assert.deepEqual(r.ledgers.map((L) => [L.label, L.role]), [['agent-workspace', 'agent'], ['bio-line-2', 'measured']])
  assert.equal(r.counts.match, 5)
  assert.deepEqual(r.steps.map((s) => s.outputs.map((o) => `${o.state} ${o.path}`)), [[`match ${DA.OUT.normalized}`], [`match ${DA.OUT.ic50}`]])
  assert.deepEqual(r.steps.map((s) => s.inputs.map((x) => x.state)), [['measured'], ['derived']])
  assert.equal(r.steps[0].inputs[0].measured[0].path, EDIT.path)
  assert.ok(r.steps.every((s) => s.lineage.tracesToMeasured))
  r = (await DA.audit(lab, { pool, cite: true })).report
  assert.equal(r.verdict, 'review')
  assert.deepEqual(r.forReview.map((g) => g.code), ['untraced-input'])
  assert.deepEqual(r.steps[2].inputs.map((x) => x.state), ['measured', 'untraced'])
  r = (await DA.audit(lab, { pool, edited: true })).report
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(r.problems.map((p) => [p.code, p.path]), [['changed', EDIT.path]])
  const signed = await DA.signOff(lab, (await DA.audit(lab, { pool })).report)
  assert.equal(signed.verified.ok, true)
  r = (await DA.audit(lab, { pool })).report
  assert.equal(r.verdict, 'pass')
  assert.deepEqual(r.steps.map((s) => s.review.state), ['approved', 'approved'])
  assert.equal(r.ledgers.find((L) => L.role === 'reviewer').ledgerPath, `reviews/${DA.reviewFile(DA.REVIEWER)}`)
  // the instrument key is the station key and the reviewer key is listed, so only the pin note is left (R4, R6, R7)
  assert.deepEqual(r.notes.map((n) => n.code), ['no-pinned-head'])
})
