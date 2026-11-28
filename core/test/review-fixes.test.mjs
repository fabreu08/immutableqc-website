// Regression tests for the adversarial review's core findings (docs/build-notes/reports/adversarial-review.md), one per
// finding id, under the lead's rulings R1 to R7 and R9 (core's re-run command).
import test from 'node:test'
import assert from 'node:assert/strict'
import * as IQC from '../immutableqc.mjs'
import { build, T, sha } from './_helpers.mjs'

const AG = 'immutableqc-cli/0.1.0'
const B = (s) => Buffer.byteLength(s)
const F = (s) => ({ sha256: sha(s), bytes: B(s) })
const ref = (path, c) => ({ path, sha256: sha(c), bytes: B(c) })
const keys = new Map()
const keyOf = (name) => { if (!keys.has(name)) keys.set(name, IQC.generateKeyPair()); return keys.get(name) }
const idOf = (name) => sha(`ledger ${name}`).slice(0, 32)
async function ledger(name, items, { station = name, key = name, id = name } = {}) {
  const L = await build(items, { key: await keyOf(key), station, ledgerId: idOf(id), createdAt: T(0) })
  const v = await IQC.verifyLedger(L.text)
  assert.deepEqual(v.problems, [], `${name} verifies`)
  return { ...L, v, id: idOf(id), name, keyId: v.keyId }
}
const cut = (L, k) => IQC.verifyLedger(L.lines.slice(0, -k).map((l) => l + '\n').join(''))
const files = (o) => (o === null ? null : new Map(Object.entries(o).map(([p, c]) => [p, c === null ? null : F(c)])))
const E = (L, f, extra = {}) => ({ verified: L.v, root: L.name, files: files(f), label: L.name, ...extra })
const inst = (station, list, t0 = 0) => [
  { kind: 'session', f: { station, event: 'watch-started', at: T(t0), agent: AG } },
  ...list.map(([path, c], i) => ({ kind: 'file', f: { station, path, sha256: sha(c), bytes: String(B(c)), observedAt: T(t0 + 1 + i), event: 'added' } })),
  { kind: 'session', f: { station, event: 'watch-stopped', at: T(t0 + 500), agent: AG } },
]
const step = (action, inputs, outputs, at) => IQC.planStep({ station: 'analysis-server', actor: 'analysis-agent', tool: '-', action, inputs: inputs.map(([p, c]) => ref(p, c)), outputs: outputs.map(([p, c]) => ref(p, c)), at: T(at) })
const review = (reviewer, subjects, decision, at) => IQC.planReview({ station: 'Browser', reviewer, subjects, decision, at: T(at) })
const subj = (L, k = 0) => { const r = L.records.filter((x) => x.kind === 'step')[k]; return { ledgerId: L.id, n: r.n, h: r.h } }
const codes = (l) => l.map((g) => g.code)
const pin = (L, head = L.v.head) => IQC.formatPinLine(L.id, head, T(600))

const P = 'well,signal\nA1,0.9\n', N = 'well,norm\nA1,1.0\n', X = 'made up\n'
const bio = await ledger('bio', inst('bio-line-2', [['plate.csv', P]]))
const agent = await ledger('agent', [step('Normalize the plate', [['in/plate.csv', P]], [['out/norm.csv', N]], 1000)], { station: 'analysis-server' })
const agentFiles = { 'in/plate.csv': P, 'out/norm.csv': N }
const lab = () => [E(bio, { 'plate.csv': P }), E(agent, agentFiles)]

// R1 ----------------------------------------------------------------------------------------------------------------
test('INT-1: a ledger of file records audited with no folder is a review item, never a pass', () => {
  let r = IQC.auditMany([E(bio, null, { root: null })])
  assert.equal(r.verdict, 'review')
  assert.deepEqual(codes(r.forReview), ['files-not-checked'])
  assert.deepEqual(r.forReview[0].items, ['bio seals 1 file, but no folder was checked against it'])
  r = IQC.auditMany([E(agent, agentFiles), E(bio, null, { root: null, label: 'old.ledger.jsonl' })])
  assert.ok(codes(r.forReview).includes('files-not-checked'))
  // a renamed station ledger is never taken for a copy of the ledger alone: no other copy of its id holds its files
  r = IQC.auditMany([E(agent, agentFiles), E(bio, null, { root: null, label: 'bio/old.ledger.jsonl' }), E(bio, {}, { root: 'bio2', label: 'bio2' })])
  assert.equal(r.verdict, 'fail', 'every copy of it lacks its files')
  assert.equal(IQC.audit(bio.v, null).verdict, 'review')
})

test('INT-2: a sealed file present but unreadable (or an NFC/NFD twin, null in the map) is a review item', () => {
  const a = IQC.audit(bio.v, files({ 'plate.csv': null }), { expectHead: IQC.formatHead(bio.v.head) })
  assert.equal(a.verdict, 'review')
  assert.deepEqual(codes(a.forReview), ['not-checked'])
  assert.equal(a.summary, 'Review: 1 sealed file could not be checked. Each is recorded below.')
  const r = IQC.auditMany([E(bio, { 'plate.csv': null }), E(agent, agentFiles)])
  assert.equal(r.verdict, 'review')
  assert.ok(codes(r.forReview).includes('not-checked'))
  assert.equal(IQC.audit(bio.v, files({ 'plate.csv': null }), { strict: true }).verdict, 'fail')
})

test('CLI-2: the pass sentence claims only what was checked', async () => {
  // a sealed file left out of the audit: "1 of 2 sealed files", never "all 2 files match"
  const L = await ledger('cli2', inst('bio-line-2', [['plate.csv', P], ['old.ledger.jsonl', 'x']]))
  let a = IQC.audit(L.v, files({ 'plate.csv': P, 'old.ledger.jsonl': 'changed' }), { expectHead: IQC.formatHead(L.v.head) })
  assert.equal(a.verdict, 'pass')
  assert.equal(a.summary, 'Pass: 1 of 2 sealed files matches its seal (1 left out), and the ledger is intact (1 note).')
  const only = await ledger('cli2b', inst('bio-line-2', [['sub/ImmutableQC/ledger.jsonl', 'x']]))
  a = IQC.audit(only.v, files({}))
  assert.match(a.summary, /^Pass: the sealed file was not checked \(1 left out\), and the ledger is intact/)
  assert.doesNotMatch(a.summary, /recorded as removed/)
  // an unreadable file never yields a pass sentence
  assert.match(IQC.auditMany([E(bio, { 'plate.csv': null })]).summary, /^Review: /)
})

// R2 ----------------------------------------------------------------------------------------------------------------
test('INT-8: seal and audit share one never-data rule; a path sealed before it is a note, not missing', async () => {
  for (const p of ['ImmutableQC/ledger.jsonl', 'sub/ImmutableQC/README.txt', 'sub/immutableqc/agent.lock', 'j-rivera.ledger.jsonl', 'r/X.LEDGER.JSONL']) assert.equal(IQC.isNeverDataPath(p), true, p)
  for (const p of ['a.csv', 'ImmutableQCx/a.csv', 'ledger.jsonl', 'notes.jsonl']) assert.equal(IQC.isNeverDataPath(p), false, p)
  const present = files({ 'a.csv': 'a', 'sub/ImmutableQC/ledger.jsonl': 'l', 'sub/immutableqc/agent.lock': 'k', 'j-rivera.ledger.jsonl': 'j' })
  const fresh = await IQC.verifyLedger((await build([])).text)
  const plan = IQC.planSeal(fresh, present, { mode: 'first', station: 'S', observedAt: T(1) })
  assert.deepEqual(plan.map((x) => x.f.path), ['a.csv'])
  // a ledger that sealed them before the rule: not missing, not "removed" by the next seal; a note
  const old = await ledger('int8', inst('S', [['a.csv', 'a'], ['j-rivera.ledger.jsonl', 'j'], ['sub/ImmutableQC/ledger.jsonl', 'l'], ['analysis/ic50.csv', 'i']]))
  assert.deepEqual(IQC.planSeal(old.v, files({ 'a.csv': 'a', 'analysis/ic50.csv': 'i' }), { mode: 'unwatched', station: 'S', observedAt: T(9) }), [])
  const r = IQC.auditMany([E(old, { 'a.csv': 'a' }, { nested: ['analysis'] }), E(agent, agentFiles, { root: 'analysis' })])
  assert.notEqual(r.verdict, 'fail')
  assert.deepEqual(r.files.filter((f) => f.ledger === 0).map((f) => [f.path, f.state]), [['a.csv', 'match'], ['analysis/ic50.csv', 'excluded'], ['j-rivera.ledger.jsonl', 'excluded'], ['sub/ImmutableQC/ledger.jsonl', 'excluded']])
  assert.ok(codes(r.notes).includes('excluded-after-seal'))
  // a later --ignore of a sealed path: a note too, not missing
  const a = IQC.audit(old.v, files({ 'analysis/ic50.csv': 'i' }), { ignore: ['a.csv'] })
  assert.equal(a.files.find((f) => f.path === 'a.csv').state, 'excluded')
  assert.equal(a.counts.missing, 0)
})

// R3 ----------------------------------------------------------------------------------------------------------------
test('CLI-3: a pin file fails a ledger that was started over (a new ledger id)', async () => {
  const restarted = await ledger('bio-restart', inst('bio-line-2', [['plate.csv', 'edited']]), { key: 'bio-restart' })
  const r = IQC.auditMany([E(restarted, { 'plate.csv': 'edited' })], { pinLines: pin(bio) })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['pin-ledger-missing'])
})

test('MCP-1: an agent ledger deleted and restarted fails against the pin file', async () => {
  const again = await ledger('agent-again', [], { station: 'analysis-server', key: 'agent' })
  const r = IQC.auditMany([E(bio, { 'plate.csv': P }), E(again, agentFiles)], { pinLines: [pin(bio), pin(agent)].join('\n') })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['pin-ledger-missing'])
  assert.equal(r.problems[0].ledgerId, agent.id)
})

test('HON-1: a ledger rewritten under a new ledger id with the same key fails the pin file', async () => {
  const rewritten = await ledger('bio-rewritten', inst('bio-line-2', [['plate.csv', 'edited']]), { key: 'bio' })
  const r = IQC.auditMany([E(rewritten, { 'plate.csv': 'edited' })], { pinLines: pin(bio) })
  assert.equal(r.verdict, 'fail')
  assert.equal(r.counts.pinsMissing, 1)
})

test('INT-5: a deleted ledger named by the pin file fails, and the message says how to include one kept elsewhere', () => {
  const r = IQC.auditMany([E(bio, { 'plate.csv': P })], { pinLines: [pin(bio), pin(agent)].join('\n') })
  assert.equal(r.verdict, 'fail')
  assert.match(r.problems[0].message, /no audited ledger has that id\. Its ledger file is not where an audit finds one \(ImmutableQC\/ledger\.jsonl in the folder it seals, or a file named \*\.ledger\.jsonl\): it was renamed or moved, deleted, or started over\. Give a renamed one, or one kept elsewhere, with --ledger <file>/)
  assert.equal(r.expectations.pins.find((x) => x.ledgerId === agent.id).ok, false)
})

test('MISSED-3: one restarted folder with a pin file: fail, not a pass with a note', async () => {
  const restarted = await ledger('m3', inst('bio-line-2', [['plate.csv', 'edited']]))
  const r = IQC.auditMany([E(restarted, { 'plate.csv': 'edited' }, { folderOwn: true })], { pinLines: pin(bio) })
  assert.equal(r.summary, 'Fail: 1 pinned ledger is missing.')
  assert.ok(!codes(r.notes).includes('pin-other-ledger'))
})

test('MISSED-1: an expected head with no ledger id is never satisfied by any ledger', async () => {
  const fresh = await ledger('m1-new', inst('bio-line-2', [['plate.csv', 'edited']]))
  const backup = { ...E(bio, { 'plate.csv': P }), root: 'backup', label: 'backup' }
  let r = IQC.auditMany([E(fresh, { 'plate.csv': 'edited' }), backup], { expectHeads: [IQC.formatHead(bio.v.head)] })
  assert.equal(r.verdict, 'fail')
  assert.match(r.problems[0].message, /names no ledger id.*name the ledger id/)
  r = IQC.auditMany([E(fresh, { 'plate.csv': 'edited' }), backup], { expectHeads: [`${bio.id}:${IQC.formatHead(bio.v.head)}`] })
  assert.equal(r.expectations.heads[0].ok, true, 'a 32-hex ledger id prefix binds it')
  // an expected key with several ledgers: each ledger signed by another key fails
  r = IQC.auditMany([E(fresh, { 'plate.csv': 'edited' }), backup], { expectKeyIds: [bio.keyId] })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['unexpected-key'])
})

test('MISSED-15: with the original kept in a subfolder, a restarted folder fails the head and key that iqc head printed', async () => {
  const fresh = await ledger('m15-new', inst('bio-line-2', [['plate.csv', 'edited']]))
  const entries = [E(fresh, { 'plate.csv': 'edited' }, { folderOwn: true }), { ...E(bio, { 'plate.csv': P }), root: 'backup', label: 'backup' }]
  const r = IQC.auditMany(entries, { pinLines: pin(bio), expectHeads: [IQC.formatHead(bio.v.head)], expectKeyIds: [bio.keyId] })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['expect-head', 'unexpected-key'])
  assert.match(r.problems[0].message, /^m15-new: /)
})

test('HON-1 (re-test): a restarted folder with a planted copy of the pinned ledger fails the pin file alone', async () => {
  const fresh = await ledger('hon1-new', inst('bio-line-2', [['plate.csv', 'edited']]), { key: 'hon1-new' })
  const entries = [E(fresh, { 'plate.csv': 'edited' }, { folderOwn: true }), { ...E(bio, { 'plate.csv': P }), root: 'backup', label: 'backup' }]
  const r = IQC.auditMany(entries, { pinLines: pin(bio) })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['ledger-not-pinned'])
  assert.equal(r.problems[0].ledgerId, fresh.id)
  assert.match(r.problems[0].message, /^hon1-new is this folder's own ledger .*no pin line or pinned head names it, while they name backup: .*started over/)
  assert.equal(r.summary, "Fail: the folder's own ledger is not pinned.")
  // honest: the folder's own ledger is the pinned one, with another ledger beside it
  assert.equal(IQC.auditMany([{ ...entries[1], folderOwn: true, root: '' }, E(agent, agentFiles)], { pinLines: pin(bio), stationKeys: [bio.keyId] }).verdict, 'pass')
})

test('MISSED-3 (re-test): an expected head bound to a planted copy alone does not pass the restarted folder', async () => {
  const fresh = await ledger('m3-new', inst('bio-line-2', [['plate.csv', 'edited']]), { key: 'm3-new' })
  const entries = [E(fresh, { 'plate.csv': 'edited' }, { folderOwn: true }), { ...E(bio, { 'plate.csv': P }), root: 'backup', label: 'backup' }]
  const r = IQC.auditMany(entries, { expectHeads: [`${bio.id}:${IQC.formatHead(bio.v.head)}`] })
  assert.equal(r.expectations.heads[0].ok, true)
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['ledger-not-pinned'])
})

test('MISSED-2: a planted uncut copy does not hide a cut: every copy of a ledger id is checked against the pin', async () => {
  const L = await ledger('m2', inst('bio-line-2', [['plate.csv', P], ['b.csv', 'out of spec']]))
  const shortV = await cut(L, 2)
  const r = IQC.auditMany([{ verified: shortV, root: 'station', files: files({ 'plate.csv': P }), label: 'station' }, { verified: L.v, root: null, files: null, label: 'station/ImmutableQC/0.ledger.jsonl' }], { pinLines: pin(L) })
  assert.equal(r.verdict, 'fail')
  assert.match(r.problems.find((p) => p.code === 'pin').message, /^station: pin line 1 .*this copy of the ledger has only 2 records: it was cut, or it is an older copy\.$/)
  assert.ok(codes(r.forReview).includes('duplicate-ledger'))
  // duplicates alone: a review item, not a failure with tampering wording (INT-9)
  const d = IQC.auditMany([E(bio, { 'plate.csv': P }), { ...E(bio, { 'plate.csv': P }), root: 'copy', label: 'copy' }])
  assert.equal(d.verdict, 'review')
  assert.deepEqual(codes(d.forReview), ['duplicate-ledger'])
})

// R4 ----------------------------------------------------------------------------------------------------------------
const forged = await ledger('forged', inst('bio-line-2', [['x.csv', X]]))
const agentX = await ledger('agentx', [step('Use x', [['in/x.csv', X]], [['out/y.csv', 'y']], 1000)], { station: 'analysis-server' })
const xLab = () => [E(bio, { 'plate.csv': P }), E(forged, { 'x.csv': X }), E(agentX, { 'in/x.csv': X, 'out/y.csv': 'y' })]

test('HON-2, decision 1: without --station-key, measured inputs are a review, never a pass; with it the invented input is untraced', async () => {
  // the attack: an agent makes its own ledger and key, seals an input it invented, and cites it in a step
  let r = IQC.auditMany(xLab())
  assert.equal(r.steps[0].inputs[0].state, 'measured')
  assert.equal(r.verdict, 'review')
  assert.deepEqual(codes(r.forReview), ['station-keys-not-listed'])
  assert.ok(!codes(r.notes).includes('station-keys-not-listed'), 'no longer a note')
  const g = r.forReview[0]
  assert.deepEqual(g.items, [`${forged.keyId} (forged): counted as measuring the inputs of 1 agent step`])
  assert.deepEqual(g.records, [{ ledgerId: agentX.id, ledger: 2, n: 1 }])
  assert.ok(g.message.includes(`keys counted: ${forged.keyId} (forged)`) && /A reviewer's approval does not clear this: audit again with --station-key <key id> for each instrument/.test(g.message), g.message)
  assert.equal(r.summary, 'Review: inputs were counted as measured from 1 key not listed with --station-key. Each is recorded below.')
  assert.equal(IQC.auditMany(xLab(), { strict: true }).verdict, 'fail')
  // a reviewer's approval of the step does not clear it
  const ok = await ledger('rv-hon2', [review('J. Rivera', [subj(agentX)], 'approved', 2000)], { station: 'Browser' })
  r = IQC.auditMany([...xLab(), E(ok, null, { root: null })])
  assert.equal(r.steps[0].review.state, 'approved')
  assert.equal(r.verdict, 'review')
  assert.deepEqual(codes(r.forReview), ['station-keys-not-listed'])
  // with the instrument's key listed, the invented input is untraced: review for that reason
  r = IQC.auditMany(xLab(), { stationKeys: [bio.keyId] })
  assert.equal(r.verdict, 'review')
  assert.deepEqual(codes(r.forReview), ['untraced-input'])
  assert.equal(r.steps[0].inputs[0].state, 'untraced')
  assert.equal(r.steps[0].inputs[0].why, `sealed by key ${forged.keyId}, not a listed station key`)
  assert.ok(!codes(r.notes).includes('station-keys-not-listed'))
  // an honest lab audited with the right --station-key passes
  r = IQC.auditMany(lab(), { stationKeys: [bio.keyId] })
  assert.equal(r.verdict, 'pass')
  assert.ok(!codes(r.forReview).length && !codes(r.notes).includes('station-keys-not-listed'))
  // a folder with no step records is unchanged: nothing measured an agent's input, so nothing to list
  r = IQC.auditMany([E(bio, { 'plate.csv': P })])
  assert.equal(r.verdict, 'pass')
  assert.deepEqual([codes(r.forReview), codes(r.notes)], [[], ['no-pinned-head']])
  assert.equal(IQC.audit(bio.v, files({ 'plate.csv': P })).verdict, 'pass')
})

test("INT-4: an agent's own ledger never measures its own inputs", async () => {
  const self = await ledger('self', [...inst('analysis-server', [['in/x.csv', X]]), step('Use x', [['in/x.csv', X]], [['out/y.csv', 'y']], 1000)], { station: 'analysis-server' })
  const r = IQC.auditMany([E(self, { 'in/x.csv': X, 'out/y.csv': 'y' })])
  assert.equal(r.steps[0].inputs[0].state, 'untraced')
  assert.equal(r.verdict, 'review')
})

test('KEY-2: with station keys, only ledgers signed by a listed key measure; a listed key that signs nothing fails', () => {
  let r = IQC.auditMany(xLab(), { stationKeys: [bio.keyId.toUpperCase()] })
  assert.deepEqual(codes(r.forReview), ['untraced-input'])
  r = IQC.auditMany(xLab(), { stationKeys: [bio.keyId, '0123456789abcdef'] })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['station-key-not-found'])
  assert.throws(() => IQC.auditMany(xLab(), { stationKeys: ['nope'] }), /16 hex characters/)
  assert.ok(r.rerun[1].includes(`--station-key ${bio.keyId} --station-key 0123456789abcdef`))
})

test('CLI-6: an added station ledger with an unexpected key fails a lab audit with --expect-key; keys are listed', () => {
  const r = IQC.auditMany(xLab(), { expectKeyIds: [bio.keyId, agentX.keyId] })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['unexpected-key'])
  assert.match(r.problems[0].message, new RegExp(`^forged is signed with key ${forged.keyId}, which is not among the expected keys\\. The keys found: `))
  assert.equal(IQC.auditMany(xLab(), { expectKeyIds: [bio.keyId, agentX.keyId, forged.keyId], stationKeys: [bio.keyId] }).verdict, 'review')
})

test('CLI-5 (R4): bytes an agent wrote and a station also sealed are traced as derived, so the lineage is kept', async () => {
  const sealedOut = await ledger('sealed-out', inst('bio-line-2', [['norm.csv', N]], 2000))
  const two = await ledger('two', [step('Normalize', [['in/plate.csv', P]], [['out/norm.csv', N]], 1000), step('Fit', [['out/norm.csv', N]], [['out/fit.csv', 'f']], 1001)], { station: 'analysis-server' })
  const r = IQC.auditMany([E(bio, { 'plate.csv': P }), E(sealedOut, { 'norm.csv': N }), E(two, { 'in/plate.csv': P, 'out/norm.csv': N, 'out/fit.csv': 'f' })])
  const inp = r.steps[1].inputs[0]
  assert.deepEqual([inp.state, inp.step.n, inp.measured[0].ledgerId], ['derived', 1, sealedOut.id])
})

// R5 ----------------------------------------------------------------------------------------------------------------
const noIn = await ledger('noin', [step('Write the standard curve', [], [['standard.csv', 'S']], 1000), step('Fit against it', [['in/plate.csv', P], ['standard.csv', 'S']], [['result.csv', 'R']], 1001)], { station: 'analysis-server' })
const noInFiles = { 'standard.csv': 'S', 'in/plate.csv': P, 'result.csv': 'R' }

test('INT-7: a step that names no inputs is a review item; a reviewer approval clears it; no "every input traced"', async () => {
  let r = IQC.auditMany([E(bio, { 'plate.csv': P }), E(noIn, noInFiles)], { stationKeys: [bio.keyId] })
  assert.equal(r.verdict, 'review')
  assert.deepEqual(codes(r.forReview), ['no-inputs'])
  assert.deepEqual(r.forReview[0].items, ['noin: Step 1 ("Write the standard curve") names no inputs: its outputs trace to nothing measured'])
  const rv = await ledger('rv-noin', [review('J. Rivera', [subj(noIn, 0)], 'approved', 2000)], { station: 'Browser' })
  r = IQC.auditMany([E(bio, { 'plate.csv': P }), E(noIn, noInFiles), E(rv, null, { root: null })], { stationKeys: [bio.keyId] })
  assert.equal(r.verdict, 'pass')
  assert.doesNotMatch(r.summary, /every input traced/)
  // N5: only the step the reviewer signed off is called approved, never the step derived from its output
  assert.equal(r.summary, `Pass: all 3 ledgers are intact, 1 file matches its seal and 2 agent steps are recorded, 2 of them not tracing to measurements: 1 approved by key ${rv.keyId}, signed as J. Rivera; 1 awaiting review (3 notes).`)
  assert.doesNotMatch(r.summary, /are approved by a reviewer/)
})

test('N5: the pass sentence counts and names only the steps a reviewer signed off, by key, and how many await review', async () => {
  const two = await ledger('n5-two', [step('Normalize', [['in/plate.csv', P]], [['out/norm.csv', N]], 1000), step('Fit', [['out/norm.csv', N]], [['out/fit.csv', 'F']], 1001), step('Report', [['out/fit.csv', 'F']], [['out/r.md', 'M']], 1002)], { station: 'analysis-server' })
  const twoFiles = { 'in/plate.csv': P, 'out/norm.csv': N, 'out/fit.csv': 'F', 'out/r.md': 'M' }
  const a = await ledger('n5-a', [review('J. Rivera', [subj(two, 0), subj(two, 1)], 'approved', 2000)], { station: 'Browser' })
  const b = await ledger('n5-b', [review('K. Osei', [subj(two, 1)], 'approved', 2001)], { station: 'Browser' })
  const base = [E(bio, { 'plate.csv': P }), E(two, twoFiles)]
  let r = IQC.auditMany([...base, E(a, null, { root: null }), E(b, null, { root: null })], { stationKeys: [bio.keyId] })
  assert.equal(r.verdict, 'pass')
  assert.equal(r.summary, `Pass: all 4 ledgers are intact, 1 file matches its seal and 3 agent steps are recorded with every input traced: 2 approved (2 by key ${a.keyId}, signed as J. Rivera; 1 by key ${b.keyId}, signed as K. Osei); 1 awaiting review (3 notes).`)
  // with --reviewer-key, an approval from another key does not count and is not named
  r = IQC.auditMany([...base, E(a, null, { root: null }), E(b, null, { root: null })], { stationKeys: [bio.keyId], reviewerKeys: [b.keyId] })
  assert.equal(r.summary, `Pass: all 4 ledgers are intact, 1 file matches its seal and 3 agent steps are recorded with every input traced: 1 approved by key ${b.keyId}, signed as K. Osei; 2 awaiting review (3 notes).`)
  // no review at all
  r = IQC.auditMany(base, { stationKeys: [bio.keyId] })
  assert.equal(r.summary, 'Pass: all 2 ledgers are intact, 1 file matches its seal and 3 agent steps are recorded with every input traced: 3 awaiting review (2 notes).')
})

test('MISSED-10: an output of a step with no inputs does not launder an invented file', () => {
  const r = IQC.auditMany([E(bio, { 'plate.csv': P }), E(noIn, noInFiles)])
  assert.equal(r.steps[1].inputs[1].state, 'derived')
  const lo = r.lineage.outputs.find((o) => o.path === 'result.csv')
  assert.deepEqual([lo.tracesToMeasured, lo.empty], [false, true])
  assert.equal(r.verdict, 'review')
})

// R6 ----------------------------------------------------------------------------------------------------------------
test('INT-3: a forged approval under the same reviewer name and another key does not override a rejection', async () => {
  const real = await ledger('rv-real', [review('J. Rivera', [subj(agent)], 'rejected', 2000)], { station: 'Browser' })
  const fake = await ledger('rv-fake', [review('J. Rivera', [subj(agent)], 'approved', 3000)], { station: 'Browser' })
  const r = IQC.auditMany([...lab(), E(real, null, { root: null }), E(fake, null, { root: null })])
  assert.equal(r.steps[0].review.state, 'rejected')
  assert.equal(r.verdict, 'review')
  assert.deepEqual(r.steps[0].review.decisions.map((d) => [d.keyId, d.latest]), [[real.keyId, true], [fake.keyId, true]])
})

test('KEY-1: within a key the highest record number wins, not the self-written time', async () => {
  const one = await ledger('rv-one', [review('J. Rivera', [subj(agent)], 'approved', 3000), review('J. Rivera', [subj(agent)], 'question', 2000)], { station: 'Browser' })
  assert.equal(IQC.auditMany([...lab(), E(one, null, { root: null })]).steps[0].review.state, 'question')
  // two ledgers of one key: by their own time
  const a = await ledger('rv-k1', [review('J. Rivera', [subj(agent)], 'rejected', 2000)], { station: 'Browser', key: 'rv-same' })
  const b = await ledger('rv-k2', [review('J. Rivera', [subj(agent)], 'approved', 3000)], { station: 'Browser', key: 'rv-same' })
  assert.equal(IQC.auditMany([...lab(), E(a, null, { root: null }), E(b, null, { root: null })]).steps[0].review.state, 'approved')
})

test('MISSED-6: with reviewer keys, approvals count only from listed keys; without them a note names the keys', async () => {
  const real = await ledger('rv-real6', [review('J. Rivera', [subj(agent)], 'approved', 2000)], { station: 'Browser' })
  const fake = await ledger('rv-fake6', [review('J. Rivera', [subj(agent)], 'approved', 3000)], { station: 'Browser' })
  let r = IQC.auditMany([...lab(), E(fake, null, { root: null })], { reviewerKeys: [real.keyId] })
  assert.equal(r.steps[0].review.state, 'awaiting review')
  assert.ok(codes(r.notes).includes('review-unlisted-key'))
  r = IQC.auditMany([...lab(), E(real, null, { root: null })], { reviewerKeys: [real.keyId] })
  assert.equal(r.steps[0].review.state, 'approved')
  r = IQC.auditMany([...lab(), E(fake, null, { root: null })])
  assert.ok(r.notes.find((n) => n.code === 'reviewer-keys-not-listed').message.includes(`${fake.keyId} (J. Rivera)`))
  // a rejection from any key still counts
  const rej = await ledger('rv-rej6', [review('K. Osei', [subj(agent)], 'rejected', 2500)], { station: 'Browser' })
  assert.equal(IQC.auditMany([...lab(), E(real, null, { root: null }), E(rej, null, { root: null })], { reviewerKeys: [real.keyId] }).steps[0].review.state, 'rejected')
})

// R7 ----------------------------------------------------------------------------------------------------------------
test('INT-6: an audit with no pinned head says a cut from the end cannot show; with one, the cut fails', async () => {
  const shortV = await cut(bio, 2)
  let a = IQC.audit(shortV, files({ 'plate.csv': P }))
  assert.ok(codes(a.notes).includes('no-pinned-head'))
  assert.equal(a.notes.find((n) => n.code === 'no-pinned-head').message, 'Records removed from the end of a ledger show only against a pinned head (--pin-file or --expect-head).')
  a = IQC.audit(shortV, files({ 'plate.csv': P }), { expectHead: IQC.formatHead(bio.v.head) })
  assert.equal(a.verdict, 'fail')
  assert.ok(!codes(a.notes).includes('no-pinned-head'))
})

test('MISSED-4: every ledger no pin covers gets the note; a pinned cut fails in a lab audit', async () => {
  let r = IQC.auditMany(lab(), { pinLines: pin(bio) })
  assert.deepEqual(r.notes.find((n) => n.code === 'no-pinned-head').items, [`agent: the head now is ${IQC.formatHead(agent.v.head)}`])
  r = IQC.auditMany([{ ...E(bio, { 'plate.csv': P }), verified: await cut(bio, 1) }, E(agent, agentFiles)], { pinLines: pin(bio) })
  assert.equal(r.verdict, 'fail')
  assert.match(r.problems[0].message, /records were removed from its end/)
})

// R9 (core) ---------------------------------------------------------------------------------------------------------
test('WS-1/MISSED-5: the re-run command never carries a name that could run as code in any shell', () => {
  const evil = "plate'$(New-Item -ItemType File PWNED)'x"
  for (const r of [IQC.audit(bio.v, files({ 'plate.csv': P }), { folder: evil }), IQC.auditMany(lab(), { folder: evil })]) {
    const line = r.rerun[1]
    assert.ok(line.startsWith("On the command line (replace <folder> with the folder's path): node iqc.mjs audit <folder>"), line)
    const cmd = line.slice(line.indexOf('node iqc.mjs'))
    assert.ok(!cmd.includes('$(') && !cmd.includes("'"), line)
  }
  assert.ok(IQC.audit(bio.v, files({}), { folder: 'data/run-0914' }).rerun[1].startsWith('On the command line: node iqc.mjs audit data/run-0914 '))
  const line = IQC.audit(bio.v, files({}), { folder: 'd', allowChanges: ['*.log', "a'b"] }).rerun[1]
  assert.ok(line.endsWith(' --allow-changes "*.log" --allow-changes <pattern>') && line.includes('(replace <pattern> with the pattern)'), line)
})

// Re-test of 2026-10-30 (N1 to N6) --------------------------------------------------------------------------------
test('N1: a backup copy of a station ledger (the ledger alone, rooted or not) is a copy, not missing files; never a pass', async () => {
  const SKb = { stationKeys: [bio.keyId] }
  // backup/bio/ImmutableQC/ledger.jsonl with no data files beside it, and a *.ledger.jsonl copy with no folder
  for (const copy of [{ ...E(bio, {}), root: 'backup/bio', label: 'backup/bio' }, E(bio, null, { root: null, label: 'bio/ImmutableQC/backup.ledger.jsonl' })]) {
    for (const order of [[E(bio, { 'plate.csv': P }), copy], [copy, E(bio, { 'plate.csv': P })]]) {
      const r = IQC.auditMany([...order, E(agent, agentFiles)], SKb)
      assert.equal(r.verdict, 'review', copy.label)
      assert.deepEqual(codes(r.problems), [])
      assert.deepEqual(codes(r.forReview), ['duplicate-ledger'])
      assert.match(r.forReview[0].items[0], new RegExp(`^${copy.label.replace(/[./*]/g, '\\$&')} has the same ledger id as bio \\(${bio.id}\\) and the same records, (with no folder|in a folder with no data files): a copy of that ledger alone, checked through it$`))
      assert.deepEqual(r.files.filter((f) => f.ledger === order.indexOf(copy)).map((f) => f.state), ['excluded'])
      assert.equal(r.counts.missing, 0)
      assert.equal(r.steps.length, 1, 'a copy adds no steps')
      assert.equal(r.steps[0].inputs[0].measured.length, 1, 'nor measurements')
      // pins: checked against the ledger it copies; an older copy (a prefix) does not fail a later pin
      assert.equal(IQC.auditMany([...order, E(agent, agentFiles)], { ...SKb, pinLines: [pin(bio), pin(agent)].join('\n') }).verdict, 'review')
    }
  }
  const older = { verified: await cut(bio, 2), root: 'backup/bio', files: files({}), label: 'backup/bio' }
  let r = IQC.auditMany([E(bio, { 'plate.csv': P }), older, E(agent, agentFiles)], { ...SKb, pinLines: [pin(bio), pin(agent)].join('\n') })
  assert.equal(r.verdict, 'review')
  assert.match(r.forReview[0].items[0], /and its first record, in a folder with no data files: a copy of that ledger alone/)
  // an older full backup (its data and the first records of the ledger), sorted first: an older copy, not a cut; never
  // a failure and never a pass (duplicate-ledger)
  const oldFull = { verified: await cut(bio, 2), root: 'backup/bio', files: files({ 'plate.csv': P }), label: 'backup/bio' }
  for (const pins of [undefined, pin(bio), [IQC.formatPinLine(bio.id, { n: 2, h: bio.records[1].h }, T(500)), pin(bio)].join('\n')]) {
    r = IQC.auditMany([oldFull, E(bio, { 'plate.csv': P }), E(agent, agentFiles)], { ...SKb, pinLines: pins })
    assert.equal(r.verdict, 'review', String(pins))
    assert.deepEqual([codes(r.problems), codes(r.forReview)], [[], ['duplicate-ledger']])
    assert.equal(r.forReview[0].items[0], `backup/bio has the same ledger id as bio (${bio.id}) and its first record of 3, with its own folder: an older copy (a backup), or this copy was cut and the whole ledger kept at bio; check which one the station writes to (bio is used to resolve reviews)`)
  }
  assert.match(r.expectations.pins[1].message, /^backup\/bio: pin line 2 \([^)]*\): The pin is record 3; this copy holds the first record of bio, which holds the pin: an older copy, not a cut\. bio: pin line 2 /)
  assert.equal(IQC.auditMany([oldFull, E(bio, { 'plate.csv': P })], { ...SKb, expectHeads: [`${bio.id}:${IQC.formatHead(bio.v.head)}`] }).verdict, 'review')
  // the audited folder's own copy is checked as before: cut, it fails beside an uncut backup (HON-1, MISSED-2, MISSED-3)
  r = IQC.auditMany([{ verified: await cut(bio, 2), root: '', files: files({ 'plate.csv': P }), label: 'bio' }, { ...E(bio, { 'plate.csv': P }), root: 'backup', label: 'backup' }], { ...SKb, pinLines: pin(bio) })
  assert.equal(r.verdict, 'fail', "the folder's own copy, cut, is never excused")
  assert.deepEqual(codes(r.problems), ['pin'])
  // in a lab folder, a cut station copy beside an uncut copy with all its files cannot be told from an older backup:
  // never a pass (duplicate-ledger, and the evidence stays in the folder); beside an uncut ledger alone it fails (MISSED-2)
  r = IQC.auditMany([{ verified: await cut(bio, 2), root: 'bio', files: files({ 'plate.csv': P }), label: 'bio' }, { ...E(bio, { 'plate.csv': P }), root: 'backup/bio', label: 'backup/bio' }], { ...SKb, pinLines: pin(bio) })
  assert.equal(r.verdict, 'review')
  assert.deepEqual(codes(r.forReview), ['duplicate-ledger'])
  assert.match(r.forReview[0].items[0], /^bio has the same ledger id as backup\/bio \([0-9a-f]{32}\) and its first record of 3, with its own folder: an older copy \(a backup\), or this copy was cut and the whole ledger kept at backup\/bio; check which one the station writes to/)
  assert.equal(IQC.auditMany([{ verified: await cut(bio, 2), root: 'bio', files: files({ 'plate.csv': P }), label: 'bio' }, { ...E(bio, null), root: null, label: 'bio/ImmutableQC/0.ledger.jsonl' }], { ...SKb, pinLines: pin(bio) }).verdict, 'fail')
  // a copy that diverges (another link at the pinned record) always fails
  const fork = await ledger('bio', inst('bio-line-2', [['plate.csv', 'forked']]))
  r = IQC.auditMany([{ ...E(fork, { 'plate.csv': 'forked' }), root: 'backup/bio', label: 'backup/bio' }, E(bio, { 'plate.csv': P })], { ...SKb, pinLines: pin(bio) })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['pin'])
  // an agent ledger's backup alone is a copy too: its folder holds the steps' outputs
  r = IQC.auditMany([E(bio, { 'plate.csv': P }), { ...E(agent, {}), root: 'backup/agent', label: 'backup/agent' }, E(agent, agentFiles)], { ...SKb, pinLines: [pin(bio), pin(agent)].join('\n') })
  assert.deepEqual([r.verdict, codes(r.problems), codes(r.forReview), r.steps.length], ['review', [], ['duplicate-ledger'], 1])
  // reviews resolve against the longest copy, not an older backup that sorts first, and attach to every copy's step
  const two = await ledger('n1-agent', [step('Normalize', [['in/plate.csv', P]], [['out/norm.csv', N]], 1000), step('Fit', [['out/norm.csv', N]], [['out/fit.csv', 'F']], 1001)], { station: 'analysis-server' })
  const twoFiles = { 'in/plate.csv': P, 'out/norm.csv': N, 'out/fit.csv': 'F' }
  const rv = await ledger('n1-rv', [review('J. Rivera', [subj(two, 0), subj(two, 1)], 'approved', 2000)], { station: 'Browser' })
  const backupTwo = { verified: await cut(two, 1), root: 'backup/n1-agent', files: files({ 'in/plate.csv': P, 'out/norm.csv': N }), label: 'backup/n1-agent' }
  r = IQC.auditMany([backupTwo, E(bio, { 'plate.csv': P }), E(two, twoFiles), E(rv, null, { root: null })], { ...SKb, pinLines: [pin(two), pin(bio)].join('\n') })
  assert.deepEqual([r.verdict, codes(r.problems), codes(r.forReview)], ['review', [], ['duplicate-ledger']])
  assert.deepEqual(r.steps.map((x) => [x.label, x.n, x.review.state]), [['backup/n1-agent', 1, 'approved'], ['n1-agent', 1, 'approved'], ['n1-agent', 2, 'approved']])
  r = IQC.auditMany([E(bio, {}, { root: '', folderOwn: true }), { ...E(bio, { 'plate.csv': P }), root: 'backup', label: 'backup' }], SKb)
  assert.equal(r.verdict, 'fail', "the audited folder's own ledger always has its files checked")
  assert.deepEqual(codes(r.problems), ['missing'])
  // a ledger with the same id whose records differ is no copy: its missing files fail
  const other = await ledger('bio', inst('bio-line-2', [['plate.csv', 'rewritten']]))
  assert.equal(other.id, bio.id)
  r = IQC.auditMany([E(bio, { 'plate.csv': P }), { ...E(other, {}), root: 'backup/bio', label: 'backup/bio' }], SKb)
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['missing'])
  // no copy holds the files: nothing is excused
  r = IQC.auditMany([E(bio, {}), { ...E(bio, {}), root: 'backup/bio', label: 'backup/bio' }], SKb)
  assert.deepEqual(codes(r.problems), ['missing', 'missing'])
})

test('N2, N6: a ledger the caller could not pair with the audited folder is one clear problem, never a wrong root', () => {
  const r = IQC.auditMany([E(bio, null, { root: null, label: 'elsewhere/bio.ledger.jsonl', ledgerPath: 'elsewhere/bio.ledger.jsonl', unpaired: true }), E(agent, agentFiles)], { stationKeys: [bio.keyId] })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['ledger-not-paired'])
  assert.equal(r.problems[0].message, 'elsewhere/bio.ledger.jsonl seals 1 file, none of them in the audited folder at its sealed path and size, so no folder was checked against it: it was renamed or moved from the folder it seals, or its files were removed or changed. Audit that folder with it: iqc audit <folder> --ledger elsewhere/bio.ledger.jsonl.')
  assert.ok(!codes(r.forReview).includes('files-not-checked'))
  assert.equal(r.summary, 'Fail: 1 ledger is not paired with the folder it seals.')
  // a path that could run as code is not put in the command
  const evil = IQC.auditMany([E(bio, null, { root: null, label: "x'$(rm)", ledgerPath: "x'$(rm).ledger.jsonl", unpaired: true })])
  assert.match(evil.problems[0].message, /--ledger <file>\.$/)
  // unpaired means nothing for a ledger with a folder, or with no files to check
  assert.equal(IQC.auditMany([E(bio, { 'plate.csv': P }, { unpaired: true })]).verdict, 'pass')
})

test('N2 (round 2): a ledger paired with the audited folder by its files is not silently checked against the wrong folder', () => {
  const SKb = { stationKeys: [bio.keyId] }
  const paired = (f) => E(bio, f, { root: '', label: 'lab', folderOwn: true, paired: true, ledgerPath: 'store/bio.ledger.jsonl' })
  // the attack: a copy of the sealed original at the top of the lab folder, the station's own file changed in bio/
  for (const T of ['well,signal\nA1,0.1\n', 'changed, and a new size\n']) {
    const r = IQC.auditMany([paired({ 'plate.csv': P, 'bio/plate.csv': T }), E(agent, agentFiles)], SKb)
    assert.equal(r.verdict, 'review', T)
    assert.deepEqual([codes(r.problems), codes(r.forReview)], [[], ['paired-folder-unsure']])
    assert.equal(r.forReview[0].message, '1 ledger was paired with the audited folder by the files it seals, while a folder inside holds files at as many of its sealed paths, some of them with other bytes: that folder may be the one it seals.')
    assert.equal(r.forReview[0].items[0], 'lab: bio holds files at 1 of the 1 sealed path (the audited folder holds 1), 1 with other bytes than sealed (bio/plate.csv): if store/bio.ledger.jsonl seals bio, it changed since it was sealed. Audit that folder with it: iqc audit <folder>/bio --ledger store/bio.ledger.jsonl.')
    assert.equal(r.summary, 'Review: 1 ledger was paired with a folder that may not be the one it seals. Each is recorded below.')
    assert.equal(IQC.auditMany([paired({ 'plate.csv': P, 'bio/plate.csv': T }), E(agent, agentFiles)], { ...SKb, strict: true }).verdict, 'fail')
  }
  // an identical copy in a folder inside, or one at fewer of its sealed paths, or a file it seals there itself: as before
  const two = { 'plate.csv': P }
  assert.equal(IQC.auditMany([paired({ ...two, 'backup/plate.csv': P }), E(agent, agentFiles)], SKb).verdict, 'pass')
  assert.equal(IQC.auditMany([paired({ ...two, 'bio/plate.csv': null }), E(agent, agentFiles)], SKb).verdict, 'review', 'unreadable: not shown to be the same')
  // a ledger at its own folder (not paired by the caller) is as before
  assert.equal(IQC.auditMany([E(bio, { 'plate.csv': P, 'bio/plate.csv': 'other' }, { root: '', folderOwn: true }), E(agent, agentFiles)], SKb).verdict, 'pass')
  // and paired with no subfolder holding its files
  assert.equal(IQC.auditMany([paired({ 'plate.csv': P, 'bio/other.csv': 'x' }), E(agent, agentFiles)], SKb).verdict, 'pass')
  // the single-ledger audit, for a folder with no other ledger, the same
  const one = IQC.audit(bio.v, files({ 'plate.csv': P, 'bio/plate.csv': 'well,signal\nA1,0.1\n' }), { paired: true, ledgerPath: 'store/bio.ledger.jsonl' })
  assert.equal(one.verdict, 'review')
  assert.deepEqual(codes(one.forReview), ['paired-folder-unsure'])
  assert.equal(one.forReview[0].items[0], 'bio holds files at 1 of the 1 sealed path (the audited folder holds 1), 1 with other bytes than sealed (bio/plate.csv): if store/bio.ledger.jsonl seals bio, it changed since it was sealed. Audit that folder with it: iqc audit <folder>/bio --ledger store/bio.ledger.jsonl.')
  assert.equal(one.summary, 'Review: 1 ledger was paired with a folder that may not be the one it seals. Each is recorded below.')
  assert.equal(IQC.audit(bio.v, files({ 'plate.csv': P, 'bio/plate.csv': 'other' })).verdict, 'pass', 'not paired: as before')
  assert.equal(IQC.audit(bio.v, files({ 'plate.csv': P, 'bio/plate.csv': P }), { paired: true }).verdict, 'pass', 'an identical copy')
})

test('N2 (round 2): fewer of the sealed paths in a folder inside, or sealed paths under a folder, do not count', async () => {
  const st = await ledger('n2-many', inst('bio-line-2', [['plate.csv', P], ['b.csv', 'b'], ['run1/plate.csv', 'r']]))
  const paired = (f) => E(st, f, { root: '', label: 'lab', folderOwn: true, paired: true })
  const all = { 'plate.csv': P, 'b.csv': 'b', 'run1/plate.csv': 'r' }
  // run1/plate.csv is a file it seals: not a sign that run1 is its folder
  assert.equal(IQC.auditMany([paired(all)]).verdict, 'pass')
  // one of three sealed paths in old/, with other bytes: the folder holds more of them
  assert.equal(IQC.auditMany([paired({ ...all, 'old/plate.csv': 'older' })]).verdict, 'pass')
  // as many in bio/ as at the top, and one of them changed: review
  const r = IQC.auditMany([paired({ ...all, 'bio/plate.csv': P, 'bio/b.csv': 'B', 'bio/run1/plate.csv': 'r' })])
  assert.deepEqual(codes(r.forReview), ['paired-folder-unsure'])
  assert.match(r.forReview[0].items[0], /^bio holds files at 3 of the 3 sealed paths \(the audited folder holds 3\), 1 with other bytes than sealed \(bio\/b\.csv\): if ledger [0-9a-f]{32} seals bio, it changed since it was sealed\. Audit that folder with it: iqc audit <folder>\/bio --ledger <file>\.$/)
})

test('N3: a pin file with no pin lines fails, and the no-pinned-head note still shows', () => {
  for (const text of ['', '\n\n', '# heads\n\n   \n# none yet\n', []]) {
    const r = IQC.auditMany(lab(), { pinLines: text, stationKeys: [bio.keyId] })
    assert.equal(r.verdict, 'fail', JSON.stringify(text))
    assert.deepEqual(codes(r.problems), ['pin-file-empty'])
    assert.match(r.problems[0].message, /^The pin file holds no pin lines \(it is empty, or holds only blank lines and lines starting with #\), so no head was checked against it\./)
    assert.equal(r.summary, 'Fail: the pin file holds no pin lines.')
    assert.deepEqual(r.notes.find((n) => n.code === 'no-pinned-head').items.length, 2)
    assert.equal(r.counts.pinsChecked, 0)
  }
  // no pin file at all: nothing to fail
  assert.equal(IQC.auditMany(lab(), { stationKeys: [bio.keyId] }).verdict, 'pass')
  assert.equal(IQC.auditMany(lab(), { stationKeys: [bio.keyId], pinLines: null }).verdict, 'pass')
})

test('N6: a pinned ledger that is not found is one problem per ledger id, naming a rename and --ledger', () => {
  const lines = [IQC.formatPinLine(agent.id, { n: 1, h: agent.records[0].h }, T(500)), pin(bio), pin(agent)].join('\n')
  const r = IQC.auditMany([E(bio, { 'plate.csv': P })], { pinLines: lines, stationKeys: [bio.keyId] })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['pin-ledger-missing'])
  assert.equal(r.problems[0].message, `The pin file names ledger ${agent.id} (2 pin lines; the latest pins record 1, 2026-10-01 08:10:00 UTC), and no audited ledger has that id. Its ledger file is not where an audit finds one (ImmutableQC/ledger.jsonl in the folder it seals, or a file named *.ledger.jsonl): it was renamed or moved, deleted, or started over. Give a renamed one, or one kept elsewhere, with --ledger <file> (in the app, drop it with the folder).`)
  assert.equal(r.summary, 'Fail: 1 pinned ledger is missing.')
  assert.deepEqual(r.expectations.pins.map((x) => [x.line, x.ok]), [[1, false], [2, true], [3, false]])
  assert.equal(r.expectations.pins[0].message, r.problems[0].message)
  assert.equal(r.counts.pinsMissing, 2, 'pin lines')
  assert.equal(r.counts.pinLedgersMissing, 1, 'ledger ids')
  // a listed station key whose ledger is not found (renamed so that no audit finds it) names the rename and --ledger too
  const sk = IQC.auditMany(lab(), { stationKeys: [bio.keyId, '0123456789abcdef'] }).problems
  assert.deepEqual(codes(sk), ['station-key-not-found'])
  assert.equal(sk[0].message, `No audited ledger is signed with the station key 0123456789abcdef: the key is not that station's, or the station's ledger was not included. Its ledger file is not where an audit finds one (ImmutableQC/ledger.jsonl in the folder it seals, or a file named *.ledger.jsonl): it was renamed or moved, deleted, or started over. Give a renamed one, or one kept elsewhere, with --ledger <file> (in the app, drop it with the folder). The keys found: ${bio.keyId} (bio) and ${agent.keyId} (analysis-server).`)
})

test('N4 (open, for the founder): a restart pinned into the same pin file still fails, as a shared pin file does', async () => {
  // a scheduled `iqc seal --pin-file` after ImmutableQC/ was deleted pins the new ledger into the same file: the
  // earlier ledger's pins look exactly like another station's in a shared pin file, so both fail (R3 is kept)
  const restarted = await ledger('n4-restart', inst('bio-line-2', [['plate.csv', 'edited']]), { key: 'n4-restart' })
  const lines = [pin(bio), pin(restarted)].join('\n')
  const r = IQC.auditMany([E(restarted, { 'plate.csv': 'edited' }, { root: '', folderOwn: true })], { pinLines: lines })
  assert.equal(r.verdict, 'fail')
  assert.deepEqual(codes(r.problems), ['pin-ledger-missing'])
  assert.equal(r.problems[0].ledgerId, bio.id)
})
