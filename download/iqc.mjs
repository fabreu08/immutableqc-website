#!/usr/bin/env node
// iqc.mjs: the Immutable QC agent (iqc), version 0.1.0, in one file. Seals every file in a folder as it is written,
// records the steps an AI agent takes on files, and audits a lab folder against its ledgers. Run it with Node.js 22 or
// later: node iqc.mjs help
// No dependencies, and it never uses the network: it reads files, and writes its ledgers, README.txt, lock files and
// the pin file it is given.
//
// The SHA-256 of this file is printed on immutableqc.com, beside the download link. Compare it before you run the file:
//   Windows: certutil -hashfile iqc.mjs SHA256    macOS: shasum -a 256 iqc.mjs    Linux: sha256sum iqc.mjs
//
// Built by agent/tools/bundle.mjs from agent/src/*.mjs and core/immutableqc.mjs (the one implementation of the ledger
// format, inlined below, unchanged but for its export keywords). Each module runs in its own scope. Edit those files,
// not this one: a test checks that this file is up to date.

import * as __node_crypto from 'node:crypto'
import * as __node_fs from 'node:fs'
import * as __node_fs_promises from 'node:fs/promises'
import * as __node_os from 'node:os'
import * as __node_path from 'node:path'

// ---------------------------------------------------------------------------------------------- core/immutableqc.mjs
const __core = (() => {
// Immutable QC core: ledger format version 1 (docs/product-v1.md, section 3; agent steps, reviews and the multi-ledger
// audit: section 3 as extended by docs/build-notes/spec-addendum-agents.md, B and C).
//
// The one implementation of the format, used by the command-line agent (Node 22+) and the web app (current Chrome,
// Firefox and Safari). An ES module with no imports and no dependencies. Signatures use the platform's WebCrypto
// (globalThis.crypto.subtle, read lazily, so the module loads anywhere); SHA-256 is the pure-JS hasher below
// (FIPS 180-4), synchronous and incremental. Every hex string is lowercase. "path" means an encoded path, the form
// stored in the ledger (section 3.2), unless it says "raw".
//
// Bundling: only top-level `export const`, `export function`, `export async function` and `export class`
// declarations; internal top-level names start with `_`; no default export, no export list, no top-level await, no
// import, no Node globals (Buffer, process, require).
//
// API
//   VERSION                                  '0.1.0', the version of this module (and of the tools built on it)
//   FORMAT, FORMAT_VERSION, AUDIT_FORMAT, ALG, LEDGER_DIR, LEDGER_FILE, LEDGER_PATH, HEADER_KEYS, RECORD_KEYS,
//   KINDS, MODE_EVENTS, DEFAULT_IGNORES, DECISIONS, REF_LIMIT   constants of the format (frozen)
//   toHex(bytes) -> hex;  fromHex(hex) -> Uint8Array (lowercase hex only)
//   sha256Hex(stringOrBytes) -> 64 hex      sync; strings are hashed as UTF-8
//   class Sha256                             new Sha256().update(Uint8Array|string)… .digest() -> Uint8Array(32) | .hex()
//   isTime(s), isReadingTime(s), isSealedText(s), isHex(s, len)            the text rules of 3.2, as booleans
//   encodePath(rawRelPath) -> path          NFC, `/` separators, `%`, `|` and control characters as %XX; throws
//   decodePath(path) -> raw;  validatePath(path) -> null | reason (a phrase)
//   isLedgerFolderPath(path)                 true for the root `ImmutableQC` folder and anything inside it
//   isNeverDataPath(path)                    the one rule of what is never data (planSeal never seals it, audit never
//         reports it): any segment named ImmutableQC (any case), any file named *.ledger.jsonl (any case)
//   ignoreMatcher(globs) -> (path) => bool   DEFAULT_IGNORES plus globs (* and ?), see the function
//   payloadOf(kind, f) -> text;  fingerprintOf(kind, f) -> r;  genesisOf(header) -> g;  linkOf(prevHex, rHex, n) -> h
//   encodeRef({sha256, bytes, path | rawPath}) -> '<sha256>:<bytes>:<path, "," as %2C>';  parseRef(text) -> {sha256, bytes, path}
//   encodeRefList(refs) -> text ('-' when empty; exact duplicates left out);  parseRefList(text) -> [{sha256, bytes, path}]
//   encodeSubject({ledgerId, n, h}) -> '<ledgerId>:<n>:<h>';  parseSubject(text) -> {ledgerId, n, h}
//   encodeSubjectList(subjects) -> text (1 to 1,000);  parseSubjectList(text) -> [{ledgerId, n, h}]
//   planStep({station, actor, tool?, action, inputs: [{path, sha256, bytes}], outputs: [...], at?}) -> {kind: 'step', f}
//   planReview({station, reviewer, subjects: [{ledgerId, n, h}], decision, note?, at?}) -> {kind: 'review', f}
//         both check every field rule (they throw a plain sentence); tool defaults to '-', note to '-', at to now
//   async generateKeyPair({extractable}) -> CryptoKeyPair (ECDSA P-256)
//   async publicKeyHex(publicKey) -> 130 hex;  async importPublicKeyHex(hex) -> CryptoKey
//   async exportPrivateJwk(privateKey) -> JWK;  async importPrivateJwk(jwk, {extractable}) -> CryptoKey
//   publicKeyHexOfJwk(jwk) -> 130 hex;  keyIdOf(publicKeyHex) -> 16 hex;  async keyMatches(privateKey, publicKeyHex)
//   async signLink(privateKey, hex64) -> 128 hex (low-S);  async verifyLink(publicKeyOrHex, hex64, sigHex) -> bool
//   sigProblem(sigHex) -> null | 'form' | 'range' | 'high-s';  isLowS(sigHex);  normalizeLowS(sigHex)
//   async createHeader({station, privateKey, publicKeyHex | publicKey, agent?, createdAt?, ledgerId?}) -> header
//   async createRecord({n, prev, kind, f, privateKey, ctx?}) -> record
//   async createRecords({head: {n, h}, items: [{kind, f, ctx?}], privateKey}) -> records (signed in parallel)
//   canonicalJSON(obj) -> text;  serializeLine(obj) -> text + "\n"   (header or record, keys in format order)
//   parseLedger(textOrBytes) -> {lines, header, records, problems}     structure only, sync, no checks of content
//   async verifyLedger(textOrBytes, {concurrency, onProgress(done, total), verifyBatch, batchSize}) -> verified
//         (section 3.7, below). Signature checks run concurrently with the line checks. A browser runs WebCrypto
//         operations one at a time per thread, so a page can pass verifyBatch(publicKeyHex, [{h, sig}]) ->
//         Promise<boolean[]> to spread them over Web Workers (each worker calls verifyLinks); with verifyBatch,
//         concurrency counts batches in flight (default 8) of batchSize records (default 1024).
//   async verifyLinks(publicKeyHex, [{h, sig}], {concurrency}) -> boolean[]   the worker side of verifyBatch
//   isFirstScan(verified) -> bool            whether a scan now is this ledger's first (events `existing`)
//   extendVerified(verified, records) -> verified   updated in place after appending records (no re-verification)
//   planSeal(verified, files, {mode: 'first'|'watch'|'unwatched', station, observedAt, ignore}) -> [{kind, f, ctx?}]
//   audit(verified, files|null, {expectHead, expectKeyId, allowChanges, strict, auditedAt, where: 'browser'|'command
//         line', tool, ignore, folder, paired, ledgerPath}) -> report       (section 3.8; JSON.stringify(report) is the
//         machine-readable form). paired, ledgerPath: as auditMany's entries take them.
//   auditMany([{verified, root?, files?, label?, ledgerPath?, nested?, folderOwn?, unpaired?, paired?}], {expectHeads,
//         expectKeyIds, stationKeys, reviewerKeys, allowChanges, pinLines, strict, auditedAt, where, tool, ignore, folder,
//         maxDepth}) -> report   (addendum C; see "report (auditMany)" below). nested: paths under root that belong to
//         other ledgers (discoverLedgers' nested; left out of this ledger's audit). folderOwn: the audited folder's own
//         ledger (also any entry with root ''): an expected head with no ledger id binds to it when several are audited.
//         unpaired: no root, as none of its files is in the folder the caller would pair it with, at its sealed path
//         and size (ledger-not-paired). paired: a ledger kept elsewhere that the caller paired with this folder by
//         the files it seals (paired-folder-unsure when a folder inside may be the one it seals).
//         stationKeys, reviewerKeys: key ids (16 hex; throws otherwise), see the rules below. pinLines given with no
//         pin line: pin-file-empty.
//   discoverLedgers(relativePaths) -> [{ledgerPath, root, nested?}]   the ledgers in a dropped or walked folder (addendum C)
//   parsePinLines(textOrLines) -> [{line, ledgerId, n, h, at} | {line, text, error}];  formatPinLine(ledgerId, {n, h}, at)
//   renderReportHTML(report) -> HTML         (section 3.9; an auditMany report too)
//   parseHead('n:h') -> {n, h};  formatHead({n, h}) -> 'n:h';  formatBytes(n);  formatCount(n);  formatDuration(ms)
//   escapeHTML(s)
//
// `files` (planSeal, audit): a Map, a plain object, or an array of {path, …}, keyed by encoded path, each value
//   {sha256, bytes, observedAt?, modifiedAt?}, or null for a file that is present but could not be read yet (planSeal
//   leaves it alone; audit marks it "not checked", a review item). No path isNeverDataPath matches is sealed or reported;
//   a sealed path it (or an ignore pattern, or an auditMany entry's nested folder) now leaves out is state "excluded"
//   and the note excluded-after-seal, never missing.
//
// verified (verifyLedger): {ok, header, headerOk, keyId, records, recordCount, goodCount, firstProblemLine, problems,
//   head, files, sessions, gaps, kinds}. problems: [{line, n, code, message, detail}], sorted by line; message is a
//   plain sentence that starts "Line 7 (record 6): …". head: {n, h} of the last record before the first problem
//   ({n: 0, h: g} when there is none yet; null when the header fails). files: Map path -> {path, versions, latest},
//   versions: [{n, line, kind, event, observedAt, sha256?, bytes?, modifiedAt?}], built only from the records before
//   the first problem. sessions: [{type: 'watch'|'scan', startN, start, stopN, stop, clean, open, endedByN, files,
//   lastN, lastAt, station, agent}]. gaps: [{afterN, beforeN, from, to, ms}].
//   Problem codes. Lines: empty, not-utf8, bom, crlf, blank, json, truncated, not-object, no-newline. Header:
//   header-missing, header-format, header-version, header-field, header-keyid, header-g, header-key, header-sig,
//   sig-unchecked. Records: header-again, n-form, n-gap, n-order, kind, f-form, f-key-unknown, f-key-missing, field,
//   event, r-form, prev-form, h-form, r, prev, h, sig, sig-error. Both: key-unknown, key-missing, canonical, ctx-form,
//   sig-form, sig-high-s.
// report (audit): {format: 'immutableqc-audit', version: 1, verdict: 'pass'|'review'|'fail', summary, strict,
//   filesChecked, counts, problems (the ledger's, then expect-head, expect-key, then changed and missing files by path),
//   forReview [{code, message, count, items, records: [{ledgerId, n}]}] with codes sealed-more-than-once (a path with
//   more than one sealed version) and removed (a recorded removal), each unless its path matches allowChanges (globs,
//   the ignore rule's syntax; matched changes are listed in allowChanges.matched), not-checked (a sealed file present
//   but null in the map: unreadable, or NFC/NFD twin names) and files-not-checked (no file map, and the ledger seals
//   files), notes [{code, message, count, items}] with codes unwatched, not-sealed, back-after-removal,
//   excluded-after-seal, unclean-stop (watch or MCP server sessions), gaps, no-pinned-head (no expectHead: records cut
//   from the end show only against a pinned head);
//   allowChanges {patterns, matched}, ledger (with role: measured, agent, reviewer, mixed or empty), sessions,
//   mcpSessions, gaps, expectations, files [{path, state, versions, latest, sealed, present, matchesN, records}] by path,
//   method, rerun}. File states: match, changed, missing, removed, back after removal, not sealed, not checked,
//   excluded. A pass sentence claims only what was checked ("1 of 2 sealed files matches its seal (1 left out)").
//   rerun: a folder or pattern goes into the command only when every character is in [A-Za-z0-9._/@%+=:,-] (a pattern
//   may also hold * ? and spaces, in double quotes); otherwise <folder> or <pattern>, and the line says what to put.
//   Verdict: fail on any problem; else review when forReview is not empty; else pass. strict: review and notes fail.
// report (auditMany): the same format, version and verdict levels, kind: 'many', and: counts (ledgers, records, files
//   as above summed, steps, inputs, measuredInputs, derivedInputs, untracedInputs, outputs, outputsChanged,
//   outputsMissing, outputsNotChecked, reviews, stepsApproved, stepsQuestion, stepsRejected, stepsAwaiting, problems,
//   review, notes, pinsChecked, pinFails, pinsMissing (lines), pinLedgersMissing (ids), pinFileEmpty, ledgersNotPaired,
//   unexpectedKeys, …); problems [{code, message, ledgerId, ledger,
//   records: [{ledgerId, ledger, n}], …}] (each ledger's, prefixed with its label when there are several, then
//   output-changed, output-missing, review-subject-changed, expect-head, expect-key, unexpected-key (several ledgers: a
//   ledger whose key is not in expectKeyIds; the message lists the keys found), station-key-not-found,
//   ledger-not-paired, pin, pin-ledger-missing (per ledger id that pins name and no audited ledger has), pin-unreadable,
//   pin-file-empty, ledger-not-pinned (pins or pinned heads hold for other ledgers, and none names the folderOwn one));
//   forReview (files-not-checked, paired-folder-unsure (a paired ledger: a folder inside holds files at as many of its
//   sealed paths, some with other bytes), not-checked, outputs-not-checked, duplicate-ledger, sealed-more-than-once, removed,
//   station-keys-not-listed (an item per key counted), untraced-input, no-inputs, step-cycle, input-changed-after-use,
//   review-rejected, review-question); notes (each ledger's, awaiting-review, review-unknown-ledger, unexpected-key (one ledger),
//   reviewer-keys-not-listed, review-unlisted-key, no-pinned-head (each ledger no pin or expected head covers));
//   ledgers [{ledger, label, root, ledgerPath, ledgerId, station, keyId, role, records, goodRecords, head, intact,
//   createdAt, kinds, steps, filesChecked, verdict, summary, report (its own audit, without method and rerun)}];
//   steps [{ledgerId, ledger, label, n, h, station, actor, tool, action, at, inputs [{path, sha256, bytes, state:
//   measured|derived|untraced, measured?: [{ledgerId, ledger, station, path, n, observedAt, event, sealedAgainN?}],
//   step?: {ledgerId, ledger, n}, changedAfter?: {…, n, observedAt, afterUse}, why?: why an untraced input's bytes do
//   not count}], outputs [{path, sha256, bytes, state:
//   match|changed|missing|not checked|superseded, present?, matchesStep?, supersededBy?}], review {state: approved|
//   question|rejected|awaiting review, decisions [{reviewer, keyId, decision, note, at, ledgerId, ledger, n, latest}]},
//   lineage {measured, untraced, over, cycle, empty, tracesToMeasured, sentence}}]; reviews [{ledgerId, ledger, keyId, n, h,
//   station, reviewer, decision, note, at, subjects [{ledgerId, n, h, state: matches|changed|unknown ledger, ledger?,
//   kind?, path?, why?}]}]; lineage {maxDepth, outputs [{ledgerId, ledger, n, path, sha256, state, …lineage, tree |
//   null, treeOmitted?}]}, a tree node being {path, sha256, bytes, state, measured?, step?, inputs?, stop?: cycle|
//   shown above|depth} or {stop: 'size', more}; expectations {heads, keyIds, pins}; files (every ledger's, with ledger);
//   allowChanges, method, rerun. A step's output path is relative to its own ledger's root; inputs are matched by
//   SHA-256 only (paths are labels). A step's lineage covers all its inputs (a step does not say which input made which
//   output). Trees stop at maxDepth steps (default 32), 200 nodes each and 50,000 in all; the summaries are complete.
// auditMany rules (R1 to R7 of the review fixes):
//   measured: file records count only from ledgers signed by a stationKeys key, or, with none listed, from ledgers that
//     hold no step records, and then any measured input is the review item station-keys-not-listed (decision
//     2026-11-27; an approval does not clear it). derived: the latest producing step before the consumer (same ledger:
//     lower record number; other ledgers: at <= the consumer's at), followed even when a station sealed the same bytes.
//     No time order between a station's observedAt and a step's at is checked. A pass names only the steps a key
//     approved, per key, and counts those awaiting review.
//   no-inputs: a step with no inputs is a review item unless approved. reviews: a reviewer is a key; per key the latest
//     decision (highest n in its ledger; across ledgers of one key, latest at); rejected > question > approved >
//     awaiting; with reviewerKeys only listed keys approve (others: review-unlisted-key); rejections count from any key.
//   copies: a ledger with another's id, header and records (all or the first k), with no folder or one with no data
//     file, not folderOwn, while the other's folder holds its files, is a copy of the ledger alone: its files excluded,
//     no steps of its own, skipped by pins; duplicate-ledger names it. Any other copy is audited as itself. Reviews
//     resolve against the folderOwn copy, else the longest; a review attaches to the step in every copy holding it.
//   pins and expected heads: checked against every other copy of a ledger id. A shorter copy fails ("cut, or an older
//     copy") unless it is not folderOwn and holds the first records of a copy that holds the pin and its files (an
//     older copy; duplicate-ledger keeps it for review). A head with no ledger id binds to the only ledger, else the
//     folderOwn one, else it fails ("name the ledger id").

const VERSION = '0.1.0'
const FORMAT = 'immutableqc-ledger'
const FORMAT_VERSION = 1
const AUDIT_FORMAT = 'immutableqc-audit'
const ALG = 'ECDSA-P256-SHA256'
const LEDGER_DIR = 'ImmutableQC'
const LEDGER_FILE = 'ledger.jsonl'
const LEDGER_PATH = 'ImmutableQC/ledger.jsonl'
const HEADER_KEYS = Object.freeze(['format', 'version', 'ledgerId', 'createdAt', 'station', 'alg', 'publicKey', 'keyId', 'g', 'sig', 'ctx'])
const RECORD_KEYS = Object.freeze(['n', 'kind', 'f', 'r', 'prev', 'h', 'sig', 'ctx'])
const KINDS = Object.freeze({
  file: Object.freeze({ tag: 'iqc-file-v1', label: 'file', fields: Object.freeze(['station', 'path', 'sha256', 'bytes', 'observedAt', 'event']), events: Object.freeze(['existing', 'added', 'changed', 'added-unwatched', 'changed-unwatched']) }),
  'file-removed': Object.freeze({ tag: 'iqc-file-removed-v1', label: 'removal', fields: Object.freeze(['station', 'path', 'observedAt', 'event']), events: Object.freeze(['removed', 'removed-unwatched']) }),
  session: Object.freeze({ tag: 'iqc-session-v1', label: 'session', fields: Object.freeze(['station', 'event', 'at', 'agent']), events: Object.freeze(['watch-started', 'watch-stopped', 'scan', 'mcp-started', 'mcp-stopped']) }),
  reading: Object.freeze({ tag: null, label: 'reading', fields: Object.freeze(['instrumentId', 'sensorType', 'value', 'unit', 'capturedAt']), events: null }),
  step: Object.freeze({ tag: 'iqc-step-v1', label: 'step', fields: Object.freeze(['station', 'actor', 'tool', 'action', 'inputs', 'outputs', 'at']), events: null }),
  review: Object.freeze({ tag: 'iqc-review-v1', label: 'review', fields: Object.freeze(['station', 'reviewer', 'subjects', 'decision', 'note', 'at']), events: null }),
})
const DECISIONS = Object.freeze(['approved', 'question', 'rejected'])
const REF_LIMIT = 1000
// events per planSeal mode: [new file, changed file, removed file]
const MODE_EVENTS = Object.freeze({
  first: Object.freeze(['existing', 'changed-unwatched', 'removed-unwatched']),
  watch: Object.freeze(['added', 'changed', 'removed']),
  unwatched: Object.freeze(['added-unwatched', 'changed-unwatched', 'removed-unwatched']),
})
const DEFAULT_IGNORES = Object.freeze(['.DS_Store', 'Thumbs.db', 'desktop.ini', '~$*', '*.tmp'])

const _own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const _isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o)
const _clip = (s, n = 40) => { const t = typeof s === 'string' ? s : String(s); return JSON.stringify(t.length > n ? t.slice(0, n) + '…' : t) }
const _plural = (n, one, many) => `${formatCount(n)} ${n === 1 ? one : many}`

// ------------------------------------------------------------------------------------------------------------- hex
const _HEXB = Array.from({ length: 256 }, (_, i) => (i < 16 ? '0' : '') + i.toString(16))
const _HEXRE = /^[0-9a-f]*$/
const _HEX16 = /^[0-9a-f]{16}$/
const _HEX32 = /^[0-9a-f]{32}$/
const _HEX64 = /^[0-9a-f]{64}$/
const _HEX128 = /^[0-9a-f]{128}$/
const _HEX130 = /^04[0-9a-f]{128}$/

function toHex(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes)
  let s = ''
  for (let i = 0; i < b.length; i++) s += _HEXB[b[i]]
  return s
}

const _HEXV = (() => { const t = new Uint8Array(128); for (let i = 0; i < 16; i++) t['0123456789abcdef'.charCodeAt(i)] = i; return t })()

function fromHex(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !_HEXRE.test(hex)) throw new Error('Expected lowercase hex with an even number of digits.')
  return _hexBytes(hex)
}

// for values already checked to be lowercase hex
function _hexBytes(hex) {
  const b = new Uint8Array(hex.length >> 1)
  for (let i = 0, j = 0; i < b.length; i++, j += 2) b[i] = (_HEXV[hex.charCodeAt(j)] << 4) | _HEXV[hex.charCodeAt(j + 1)]
  return b
}

function isHex(s, len) {
  return typeof s === 'string' && s.length === len && _HEXRE.test(s)
}

// ----------------------------------------------------------------------------------------------- SHA-256 (FIPS 180-4)
const _K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
const _H0 = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
const _te = new TextEncoder()

function _bytesOf(data) {
  if (typeof data === 'string') return _te.encode(data)
  if (data instanceof Uint8Array) return data
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  throw new TypeError('Expected a string, a Uint8Array or an ArrayBuffer.')
}

// Incremental SHA-256: update() any number of times with any slice sizes, then digest() or hex() once.
class Sha256 {
  constructor() {
    this._h = new Int32Array(_H0)
    this._w = new Int32Array(64)
    this._buf = new Uint8Array(64)
    this._bl = 0
    this._len = 0
    this._out = null
  }

  _reset() {
    this._h.set(_H0)
    this._bl = 0
    this._len = 0
    this._out = null
    return this
  }

  update(data) {
    if (this._out) throw new Error('This SHA-256 is already finished.')
    const d = _bytesOf(data), L = d.length
    let i = 0
    this._len += L
    if (this._bl > 0) {
      const t = Math.min(64 - this._bl, L)
      this._buf.set(d.subarray(0, t), this._bl)
      this._bl += t
      i = t
      if (this._bl < 64) return this
      this._block(this._buf, 0)
      this._bl = 0
    }
    for (; i + 64 <= L; i += 64) this._block(d, i)
    if (i < L) { this._buf.set(d.subarray(i), 0); this._bl = L - i }
    return this
  }

  _block(d, o) {
    const w = this._w, H = this._h, K = _K
    for (let i = 0; i < 16; i++, o += 4) w[i] = (d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2]
      w[i] = ((((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + w[i - 7] + w[i - 16]) | 0
    }
    let a = H[0], b = H[1], c = H[2], e = H[4], f = H[5], g = H[6], h = H[7], dd = H[3]
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0
      const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      h = g; g = f; f = e; e = (dd + t1) | 0; dd = c; c = b; b = a; a = (t1 + t2) | 0
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + dd) | 0
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0
  }

  digest() {
    if (this._out) return this._out.slice()
    const b = this._buf, len = this._len
    let bl = this._bl
    b[bl++] = 0x80
    if (bl > 56) { b.fill(0, bl, 64); this._block(b, 0); bl = 0 }
    b.fill(0, bl, 56)
    const hi = Math.floor(len / 0x20000000), lo = (len % 0x20000000) * 8
    b[56] = hi >>> 24; b[57] = hi >>> 16; b[58] = hi >>> 8; b[59] = hi
    b[60] = lo >>> 24; b[61] = lo >>> 16; b[62] = lo >>> 8; b[63] = lo
    this._block(b, 0)
    const out = new Uint8Array(32)
    for (let i = 0; i < 8; i++) { const x = this._h[i]; out[4 * i] = x >>> 24; out[4 * i + 1] = x >>> 16; out[4 * i + 2] = x >>> 8; out[4 * i + 3] = x }
    this._out = out
    return out.slice()
  }

  hex() {
    return toHex(this.digest())
  }
}

// one-shot hashing reuses one hasher and one text buffer (sha256Hex is synchronous, so nothing can interleave)
const _one = new Sha256()
let _txt = new Uint8Array(1024)

function sha256Hex(input) {
  _one._reset()
  if (typeof input === 'string' && input.length * 3 <= 65536) {
    if (input.length * 3 > _txt.length) _txt = new Uint8Array(65536)
    const { written } = _te.encodeInto(input, _txt)
    _one.update(_txt.subarray(0, written))
  } else _one.update(input)
  return toHex(_one.digest())
}

// ------------------------------------------------------------------------------------------------- text rules (3.2)
const _BADCHAR = /[|\u0000-\u001f\u007f]/
const _SURR = /[\ud800-\udfff]/
const _TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const _RTIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/
const _DEC = /^(0|[1-9][0-9]*)$/

function _wellFormed(s) {
  if (!_SURR.test(s)) return true
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1)
      if (!(d >= 0xdc00 && d <= 0xdfff)) return false
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) return false
  }
  return true
}

// A sealed field: a string with no "|", no control character (U+0000 to U+001F, U+007F) and no lone surrogate (it is
// hashed as UTF-8, where a lone surrogate has no encoding of its own).
function isSealedText(s) {
  return typeof s === 'string' && !_BADCHAR.test(s) && _wellFormed(s)
}

// YYYY-MM-DDTHH:mm:ss.sssZ, exactly what Date.prototype.toISOString() gives, and a real date
function isTime(s) {
  if (typeof s !== 'string' || !_TIME.test(s)) return false
  const t = Date.parse(s)
  return !Number.isNaN(t) && new Date(t).toISOString() === s
}

// a reading's capturedAt (the docs pages' rule): the same, where the milliseconds may be left out
function isReadingTime(s) {
  if (typeof s !== 'string' || !_RTIME.test(s)) return false
  const full = s.length === 20 ? s.slice(0, 19) + '.000Z' : s
  const t = Date.parse(full)
  return !Number.isNaN(t) && new Date(t).toISOString() === full
}

const _cpLen = (s) => { let n = 0; for (const _ of s) n++; return n }
const _stationOk = (s) => isSealedText(s) && s.length > 0 && _cpLen(s) <= 64

// ------------------------------------------------------------------------------------------------------------ paths
const _ENC = /[%|\u0000-\u001f\u007f]/g
const _ESC = /%([0-9A-F]{2})/g

function _segmentProblem(p) {
  if (p === '') return 'it is empty'
  if (p[0] === '/') return 'it starts with "/"'
  for (const s of p.split('/')) {
    if (s === '') return 'it has an empty segment (two "/" in a row, or a "/" at the end)'
    if (s === '.' || s === '..') return `it has a "${s}" segment`
  }
  return null
}

function encodePath(raw) {
  if (typeof raw !== 'string') throw new TypeError('A path must be a string.')
  if (!_wellFormed(raw)) throw new Error(`Not a valid relative path (it holds a lone surrogate): ${JSON.stringify(raw)}`)
  const p = raw.normalize('NFC')
  const why = _segmentProblem(p)
  if (why) throw new Error(`Not a valid relative path (${why}): ${JSON.stringify(raw)}`)
  return p.replace(_ENC, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
}

function validatePath(p) {
  if (typeof p !== 'string') return 'it is not a string'
  if (_BADCHAR.test(p)) return 'it holds "|" or a control character that is not percent-encoded'
  if (!_wellFormed(p)) return 'it holds a lone surrogate'
  for (let i = p.indexOf('%'); i !== -1; i = p.indexOf('%', i + 1)) {
    const hx = p.slice(i + 1, i + 3)
    if (!/^[0-9A-F]{2}$/.test(hx)) return 'it has a "%" that is not followed by two uppercase hex digits'
    const c = parseInt(hx, 16)
    if (!(c === 0x25 || c === 0x7c || c <= 0x1f || c === 0x7f)) return `it encodes "%${hx}", which must be written as itself`
  }
  const raw = p.replace(_ESC, (_, h) => String.fromCharCode(parseInt(h, 16)))
  if (raw.normalize('NFC') !== raw) return 'it is not in Unicode NFC form'
  return _segmentProblem(raw)
}

function decodePath(p) {
  const why = validatePath(p)
  if (why) throw new Error(`Not a valid encoded path (${why}): ${JSON.stringify(p)}`)
  return p.replace(_ESC, (_, h) => String.fromCharCode(parseInt(h, 16)))
}

function isLedgerFolderPath(p) {
  return p === LEDGER_DIR || (typeof p === 'string' && p.startsWith(LEDGER_DIR + '/'))
}

// The one rule of what is never data, for seal and audit alike (planSeal never seals these paths, audit never reports
// them): any path with a segment named `ImmutableQC` (any case: Windows and macOS folders usually ignore case), so a
// ledger folder at any depth with its ledger, lock, pin and README files, and any file named `*.ledger.jsonl` (a
// reviewer's or another kept ledger).
function isNeverDataPath(p) {
  if (typeof p !== 'string' || p === '') return false
  const segs = p.split('/')
  const dir = LEDGER_DIR.toLowerCase()
  for (const s of segs) if (s.toLowerCase() === dir) return true
  const name = segs[segs.length - 1].toLowerCase()
  return name.length > _LEDGER_EXT.length && name.endsWith(_LEDGER_EXT)
}
const _LEDGER_EXT = '.ledger.jsonl'

// Ignore rules, shared by planSeal and audit: DEFAULT_IGNORES plus the given globs. `*` matches any run of characters
// and `?` one character, never "/"; matching ignores case (Windows and macOS folders usually do). A glob without "/"
// matches any one segment of the path (a file name, or a folder name, which ignores everything inside it); a glob with
// "/" matches the whole relative path. Paths are matched decoded (raw), so "50%*" matches "50% B.csv".
function ignoreMatcher(globs = []) {
  return _globMatcher([...DEFAULT_IGNORES, ...(globs || [])], 'An ignore pattern')
}

// The same glob rule for any list (audit's allowChanges uses it with no default patterns); an empty list matches nothing.
function _globMatcher(list, what) {
  if (list != null && !Array.isArray(list)) list = [list]
  const res = (list || []).map((g) => {
    if (typeof g !== 'string' || g === '') throw new Error(`${what} must be a non-empty string.`)
    const body = g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
    return { whole: g.includes('/'), re: new RegExp(`^${body}$`, 'i') }
  })
  if (!res.length) return () => false
  return (p) => {
    let raw = p
    try { raw = decodePath(p) } catch { /* a raw path */ }
    const segs = raw.split('/')
    return res.some(({ whole, re }) => (whole ? re.test(raw) : segs.some((s) => re.test(s))))
  }
}

// ------------------------------------------------------------------------------------------- payload, fingerprint, link
function payloadOf(kind, f) {
  const k = KINDS[kind]
  if (!k || !_own(KINDS, kind)) throw new Error(`Unknown kind ${_clip(kind)}.`)
  const vals = k.fields.map((name) => f[name])
  return (k.tag ? [k.tag, ...vals] : vals).join('|')
}

function fingerprintOf(kind, f) {
  return sha256Hex(payloadOf(kind, f))
}

function genesisOf(header) {
  return sha256Hex(['immutableqc-ledger-v1', header.ledgerId, header.createdAt, header.station, header.alg, header.publicKey].join('|'))
}

function linkOf(prevHex, rHex, n) {
  return sha256Hex(prevHex + rHex + String(n))
}

// ------------------------------------------------------------------------------------------------------ signatures
const _EC = { name: 'ECDSA', namedCurve: 'P-256' }
const _SIGALG = { name: 'ECDSA', hash: 'SHA-256' }
const _N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551')

function _subtle() {
  const c = globalThis.crypto
  const s = c && c.subtle
  if (!s) throw new Error('Signatures cannot be made or checked here: a browser allows it only on a secure page (https or localhost).')
  return s
}

async function generateKeyPair({ extractable = false } = {}) {
  return _subtle().generateKey(_EC, !!extractable, ['sign', 'verify'])
}

async function publicKeyHex(publicKey) {
  return toHex(new Uint8Array(await _subtle().exportKey('raw', publicKey)))
}

async function importPublicKeyHex(hex) {
  if (typeof hex !== 'string' || !_HEX130.test(hex)) throw new Error('A public key must be 130 lowercase hex characters starting with 04 (an uncompressed P-256 point).')
  return _subtle().importKey('raw', fromHex(hex), _EC, true, ['verify'])
}

async function exportPrivateJwk(privateKey) {
  return _subtle().exportKey('jwk', privateKey)
}

async function importPrivateJwk(jwk, { extractable = false } = {}) {
  if (!_isObj(jwk) || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.d !== 'string') throw new Error('Not a P-256 private key in JWK form.')
  const { kty, crv, x, y, d } = jwk
  return _subtle().importKey('jwk', { kty, crv, x, y, d, ext: !!extractable }, _EC, !!extractable, ['sign'])
}

function _b64url(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('Not base64url text.')
  const out = []
  let acc = 0, bits = 0
  for (const ch of s) {
    acc = (acc << 6) | A.indexOf(ch)
    bits += 6
    if (bits >= 8) { bits -= 8; out.push((acc >>> bits) & 0xff) }
  }
  return new Uint8Array(out)
}

function publicKeyHexOfJwk(jwk) {
  if (!_isObj(jwk) || jwk.kty !== 'EC' || jwk.crv !== 'P-256') throw new Error('Not a P-256 key in JWK form.')
  const x = _b64url(jwk.x), y = _b64url(jwk.y)
  if (x.length !== 32 || y.length !== 32) throw new Error('Not a P-256 key in JWK form.')
  return '04' + toHex(x) + toHex(y)
}

function keyIdOf(pubHex) {
  if (typeof pubHex !== 'string' || !_HEX130.test(pubHex)) throw new Error('A public key must be 130 lowercase hex characters starting with 04.')
  return sha256Hex(fromHex(pubHex)).slice(0, 16)
}

// null when sigHex is a well-formed low-S signature; else 'form' (not 128 hex), 'range' (r or s is 0 or not below
// the group order) or 'high-s' (s above n/2: the second, refused form of a valid signature).
// 64-digit lowercase hex strings compare in the same order as the numbers they write
const _NHEX = _N.toString(16).padStart(64, '0')
const _HALFHEX = ((_N - BigInt(1)) / BigInt(2)).toString(16).padStart(64, '0')
const _ZERO64 = '0'.repeat(64)

function sigProblem(sigHex) {
  if (typeof sigHex !== 'string' || !_HEX128.test(sigHex)) return 'form'
  const r = sigHex.slice(0, 64), s = sigHex.slice(64)
  if (r === _ZERO64 || r >= _NHEX || s === _ZERO64 || s >= _NHEX) return 'range'
  if (s > _HALFHEX) return 'high-s'
  return null
}

function isLowS(sigHex) {
  return sigProblem(sigHex) === null
}

function normalizeLowS(sigHex) {
  if (typeof sigHex !== 'string' || !_HEX128.test(sigHex)) throw new Error('A signature must be 128 lowercase hex characters.')
  if (sigHex.slice(64) <= _HALFHEX) return sigHex
  return sigHex.slice(0, 64) + (_N - BigInt('0x' + sigHex.slice(64))).toString(16).padStart(64, '0')
}

async function signLink(privateKey, hex64) {
  if (!isHex(hex64, 64)) throw new Error('A link must be 64 lowercase hex characters.')
  const sig = new Uint8Array(await _subtle().sign(_SIGALG, privateKey, fromHex(hex64)))
  return normalizeLowS(toHex(sig))
}

async function verifyLink(publicKey, hex64, sigHex) {
  if (!isHex(hex64, 64) || sigProblem(sigHex) !== null) return false
  const key = typeof publicKey === 'string' ? await importPublicKeyHex(publicKey) : publicKey
  return _subtle().verify(_SIGALG, key, fromHex(sigHex), fromHex(hex64))
}

async function keyMatches(privateKey, pubHex) {
  const probe = toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)))
  try { return await verifyLink(pubHex, probe, await signLink(privateKey, probe)) } catch { return false }
}

// For verifyLedger's verifyBatch option, on the other side (a Web Worker, say): checks each {h, sig} against the public
// key, in order, and resolves to one boolean per item (false for a malformed or high-S signature).
const _keys = new Map()
async function verifyLinks(pubHex, items, { concurrency = 16 } = {}) {
  let key = _keys.get(pubHex)
  if (!key) {
    key = await importPublicKeyHex(pubHex)
    if (_keys.size > 8) _keys.clear()
    _keys.set(pubHex, key)
  }
  const out = new Array(items.length)
  await _pool(items.length, concurrency, async (i) => { out[i] = await verifyLink(key, items[i].h, items[i].sig) })
  return out
}

async function _pool(count, limit, fn, onTick) {
  let next = 0, done = 0
  const worker = async () => {
    while (next < count) {
      const i = next++
      await fn(i)
      done++
      if (onTick) onTick(done)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, count)) }, worker))
}

// ------------------------------------------------------------------------------- file and record references (B)
// A file reference (step inputs and outputs): <sha256>:<bytes>:<path>, the path encoded as in 3.2 with "," also written
// as %2C. A list is the references joined by ",", in the order given, without duplicates; an empty list is "-".
// A record reference (review subjects): <ledgerId>:<n>:<h>, naming one record by its link.
const _REF = /^([0-9a-f]{64}):(0|[1-9][0-9]*):([^]*)$/
const _SUBJ = /^([0-9a-f]{32}):([1-9][0-9]*):([0-9a-f]{64})$/

function _bytesText(b) {
  if (typeof b === 'bigint') b = String(b)
  else if (typeof b === 'number' && Number.isSafeInteger(b) && b >= 0) b = String(b)
  return typeof b === 'string' && _DEC.test(b) ? b : null
}

function _refParse(t) {
  if (typeof t !== 'string') return { why: 'it is not text' }
  const m = _REF.exec(t)
  if (!m) return { why: 'it must be written <SHA-256, 64 lowercase hex>:<size in bytes>:<path>' }
  if (m[3].includes(',')) return { why: 'its path holds a "," that is not written as %2C' }
  const path = m[3].replace(/%2C/g, ',')
  const why = validatePath(path)
  return why ? { why: `its path is not valid: ${why}` } : { value: { sha256: m[1], bytes: m[2], path } }
}

function _subjParse(t) {
  const m = typeof t === 'string' ? _SUBJ.exec(t) : null
  if (!m || !Number.isSafeInteger(Number(m[2]))) return { why: 'it must be written <ledger id, 32 lowercase hex>:<record number from 1>:<link h, 64 lowercase hex>' }
  return { value: { ledgerId: m[1], n: Number(m[2]), h: m[3] } }
}

function _listParse(t, one, min, what) {
  if (typeof t !== 'string') return { why: 'it is not text' }
  if (t === '-') return min > 0 ? { why: `it must name at least one ${what}` } : { list: [] }
  if (t === '') return { why: min > 0 ? `it is empty: it must name at least one ${what}` : 'it is empty (an empty list is written "-")' }
  const parts = t.split(',')
  if (parts.length > REF_LIMIT) return { why: `it names ${formatCount(parts.length)} ${what}s; at most ${formatCount(REF_LIMIT)} are allowed` }
  const seen = new Set(), list = []
  for (let i = 0; i < parts.length; i++) {
    if (seen.has(parts[i])) return { why: `${what} ${i + 1} appears twice` }
    seen.add(parts[i])
    const r = one(parts[i])
    if (r.why) return { why: `${what} ${i + 1} is not valid: ${r.why}` }
    list.push(r.value)
  }
  return { list }
}

function encodeRef(ref) {
  if (!_isObj(ref)) throw new TypeError('A file reference is an object {sha256, bytes, path} (or {sha256, bytes, rawPath}).')
  const path = ref.rawPath !== undefined ? encodePath(ref.rawPath) : ref.path
  const why = validatePath(path)
  if (why) throw new Error(`Not a valid path for a file reference (${why}): ${_clip(String(path), 80)}. Use encodePath() on the relative path, or pass rawPath.`)
  if (!isHex(ref.sha256, 64)) throw new Error(`The file reference for ${path} needs its SHA-256 as 64 lowercase hex characters.`)
  const b = _bytesText(ref.bytes)
  if (b === null) throw new Error(`The file reference for ${path} needs its size in bytes.`)
  return `${ref.sha256}:${b}:${path.replace(/,/g, '%2C')}`
}

function parseRef(text) {
  const r = _refParse(text)
  if (r.why) throw new Error(`Not a valid file reference (${r.why}): ${_clip(String(text), 80)}.`)
  return r.value
}

// refs: objects for encodeRef, or encoded references; an exact duplicate is left out (the first one stays)
function encodeRefList(refs) {
  if (!Array.isArray(refs)) throw new TypeError('A list of file references must be an array.')
  const out = [], seen = new Set()
  for (const r of refs) {
    const t = typeof r === 'string' ? (parseRef(r), r) : encodeRef(r)
    if (!seen.has(t)) { seen.add(t); out.push(t) }
  }
  if (out.length > REF_LIMIT) throw new Error(`A list holds at most ${formatCount(REF_LIMIT)} file references, not ${formatCount(out.length)}.`)
  return out.length ? out.join(',') : '-'
}

function parseRefList(text) {
  const r = _listParse(text, _refParse, 0, 'file reference')
  if (r.why) throw new Error(`Not a valid list of file references (${r.why}).`)
  return r.list
}

function encodeSubject(s) {
  const t = _isObj(s) ? `${s.ledgerId}:${s.n}:${s.h}` : s
  const r = _subjParse(t)
  if (r.why) throw new Error(`Not a valid record reference (${r.why}): ${_clip(String(t), 120)}.`)
  return t
}

function parseSubject(text) {
  const r = _subjParse(text)
  if (r.why) throw new Error(`Not a valid record reference (${r.why}): ${_clip(String(text), 120)}.`)
  return r.value
}

function encodeSubjectList(subjects) {
  if (!Array.isArray(subjects)) throw new TypeError('A list of record references must be an array.')
  const out = [], seen = new Set()
  for (const s of subjects) {
    const t = encodeSubject(s)
    if (!seen.has(t)) { seen.add(t); out.push(t) }
  }
  if (!out.length) throw new Error('A review names at least one record.')
  if (out.length > REF_LIMIT) throw new Error(`A review names at most ${formatCount(REF_LIMIT)} records, not ${formatCount(out.length)}.`)
  return out.join(',')
}

function parseSubjectList(text) {
  const r = _listParse(text, _subjParse, 1, 'record reference')
  if (r.why) throw new Error(`Not a valid list of record references (${r.why}).`)
  return r.list
}

// ------------------------------------------------------------------------------------------------- field rules (3.4)
const _textOk = (v, min, max) => isSealedText(v) && v.length >= min && _cpLen(v) <= max
const _TIMERULE = 'must be a real UTC time written as YYYY-MM-DDTHH:mm:ss.sssZ'
// name -> [label, ok(v), rule: the rest of the sentence after the label (text, or a function of the value)]
const _FIELD = {
  station: ['the station', (v) => _stationOk(v), 'must be 1 to 64 characters with no "|" and no control character'],
  path: ['the path', (v) => validatePath(v) === null, (v) => `is not valid: ${validatePath(v)}`],
  sha256: ['the file SHA-256', (v) => typeof v === 'string' && _HEX64.test(v), 'must be 64 lowercase hex characters'],
  bytes: ['the size in bytes', (v) => typeof v === 'string' && _DEC.test(v), 'must be a whole number in decimal, written as text, with no leading zero'],
  observedAt: ['the observation time', isTime, _TIMERULE],
  at: ['the session time', isTime, _TIMERULE],
  agent: ['the agent', (v) => isSealedText(v) && v.length > 0, 'must be non-empty text with no "|" and no control character'],
  instrumentId: ['the instrument id', isSealedText, 'must be text with no "|" and no control character'],
  sensorType: ['the measurement type', isSealedText, 'must be text with no "|" and no control character'],
  value: ['the value', isSealedText, 'must be text with no "|" and no control character'],
  unit: ['the unit', isSealedText, 'must be text with no "|" and no control character'],
  capturedAt: ['the capture time', isReadingTime, 'must be a real UTC time written as YYYY-MM-DDTHH:mm:ss.sssZ (the milliseconds may be left out)'],
  actor: ['the actor', (v) => _textOk(v, 1, 64), 'must be 1 to 64 characters with no "|" and no control character'],
  tool: ['the tool', (v) => _textOk(v, 1, 128), 'must be 1 to 128 characters with no "|" and no control character ("-" when it is not known)'],
  action: ['the action', (v) => _textOk(v, 1, 500), 'must be 1 to 500 characters on one line, with no "|" and no control character'],
  inputs: ['the inputs', (v) => !_listParse(v, _refParse, 0, 'file reference').why, (v) => `are not valid: ${_listParse(v, _refParse, 0, 'file reference').why}`],
  outputs: ['the outputs', (v) => !_listParse(v, _refParse, 1, 'file reference').why, (v) => `are not valid: ${_listParse(v, _refParse, 1, 'file reference').why}`],
  reviewer: ['the reviewer', (v) => _textOk(v, 1, 64), 'must be 1 to 64 characters with no "|" and no control character'],
  subjects: ['the subjects', (v) => !_listParse(v, _subjParse, 1, 'record reference').why, (v) => `are not valid: ${_listParse(v, _subjParse, 1, 'record reference').why}`],
  decision: ['the decision', (v) => DECISIONS.includes(v), `must be one of ${DECISIONS.join(', ')}`],
  note: ['the note', (v) => _textOk(v, 1, 500), 'must be 1 to 500 characters with no "|" and no control character, or "-" when there is no note'],
}

// The problems of one record's sealed fields, as phrases: [] when f holds exactly the fields of its kind, each valid.
function _fieldProblems(kind, f) {
  const k = KINDS[kind]
  if (!_isObj(f)) return [{ code: 'f-form', text: 'the sealed fields f must be a JSON object' }]
  const out = []
  const extra = Object.keys(f).filter((x) => !k.fields.includes(x))
  const missing = k.fields.filter((x) => !_own(f, x))
  if (extra.length) out.push({ code: 'f-key-unknown', text: `its sealed fields hold ${extra.length === 1 ? 'an unknown field' : 'unknown fields'} ${extra.slice(0, 5).map((x) => _clip(x)).join(', ')}${extra.length > 5 ? ' and more' : ''} (a ${kind} record holds exactly: ${k.fields.join(', ')})` })
  if (missing.length) out.push({ code: 'f-key-missing', text: `the sealed ${missing.length === 1 ? 'field' : 'fields'} ${missing.map((x) => `"${x}"`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing` })
  for (const name of k.fields) {
    if (!_own(f, name)) continue
    const v = f[name]
    if (name === 'event') {
      if (typeof v !== 'string' || !k.events.includes(v)) out.push({ code: 'event', text: `the event ${typeof v === 'string' ? _clip(v) : 'value'} is not allowed for a ${kind} record (allowed: ${k.events.join(', ')})` })
      continue
    }
    const [label0, ok, rule] = _FIELD[name]
    const label = name === 'at' && kind !== 'session' ? `the ${k.label} time` : label0
    if (typeof v !== 'string') { out.push({ code: 'field', text: `${label} must be a JSON string` }); continue }
    if (ok(v)) continue
    out.push({ code: 'field', text: `${label} ${typeof rule === 'function' ? rule(v) : rule}` })
  }
  return out
}

function _checkFields(kind, f) {
  if (!_own(KINDS, kind)) throw new Error(`Unknown kind ${_clip(kind)}.`)
  const p = _fieldProblems(kind, f)
  if (p.length) throw new Error(`Not a valid ${kind} record: ${p.map((x) => x.text).join('; ')}.`)
}

// ----------------------------------------------------------------------------------------------- serialization (3.1)
function _ordered(o) {
  if (!_isObj(o)) throw new TypeError('Expected a header or a record object.')
  const isHeader = _own(o, 'format')
  const keys = isHeader ? HEADER_KEYS : RECORD_KEYS
  const unknown = Object.keys(o).filter((k) => !keys.includes(k))
  if (unknown.length) throw new Error(`Unknown ${isHeader ? 'header' : 'record'} key ${_clip(unknown[0])}.`)
  const out = {}
  for (const k of keys) {
    if (!_own(o, k) || o[k] === undefined) continue
    if (k === 'f' && _isObj(o.f) && _own(KINDS, o.kind)) {
      const f = {}
      const fk = KINDS[o.kind].fields
      for (const name of fk) if (_own(o.f, name)) f[name] = o.f[name]
      for (const name of Object.keys(o.f)) if (!fk.includes(name)) throw new Error(`Unknown sealed field ${_clip(name)} for kind ${o.kind}.`)
      out.f = f
    } else out[k] = o[k]
  }
  return out
}

function canonicalJSON(obj) {
  return JSON.stringify(_ordered(obj))
}

function serializeLine(obj) {
  return canonicalJSON(obj) + '\n'
}

// --------------------------------------------------------------------------------------------- creating a ledger
async function createHeader({ station, privateKey, publicKeyHex: pk, publicKey, agent, createdAt, ledgerId } = {}) {
  if (!pk && publicKey) pk = await publicKeyHex(publicKey)
  if (typeof pk !== 'string' || !_HEX130.test(pk)) throw new Error('createHeader needs the public key (publicKeyHex: 130 hex, or publicKey).')
  createdAt = createdAt || new Date().toISOString()
  ledgerId = ledgerId || toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)))
  if (!_stationOk(station)) throw new Error('The station must be 1 to 64 characters with no "|" and no control character.')
  if (!isTime(createdAt)) throw new Error('createdAt must be a real UTC time written as YYYY-MM-DDTHH:mm:ss.sssZ.')
  if (!_HEX32.test(ledgerId)) throw new Error('The ledger id must be 32 lowercase hex characters.')
  if (agent !== undefined && typeof agent !== 'string') throw new Error('The agent must be text.')
  const h = { format: FORMAT, version: FORMAT_VERSION, ledgerId, createdAt, station, alg: ALG, publicKey: pk, keyId: keyIdOf(pk) }
  h.g = genesisOf(h)
  h.sig = await signLink(privateKey, h.g)
  if (!(await verifyLink(pk, h.g, h.sig))) throw new Error('The private key does not belong to this public key.')
  if (agent) h.ctx = { agent }
  return h
}

function _recordBody({ n, prev, kind, f, ctx }) {
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('A record number n must be a whole number from 1.')
  if (!isHex(prev, 64)) throw new Error('prev must be the previous link: 64 lowercase hex characters.')
  _checkFields(kind, f)
  if (ctx !== undefined && ctx !== null && !_isObj(ctx)) throw new Error('ctx must be a plain object.')
  const of = {}
  for (const name of KINDS[kind].fields) of[name] = f[name]
  const r = fingerprintOf(kind, of)
  return { n, kind, f: of, r, prev, h: linkOf(prev, r, n), ctx: ctx || undefined }
}

const _finish = (b, sig) => {
  const o = { n: b.n, kind: b.kind, f: b.f, r: b.r, prev: b.prev, h: b.h, sig }
  if (b.ctx) o.ctx = b.ctx
  return o
}

async function createRecord({ n, prev, kind, f, privateKey, ctx } = {}) {
  const b = _recordBody({ n, prev, kind, f, ctx })
  return _finish(b, await signLink(privateKey, b.h))
}

// Several records after head {n, h}: links are computed in order, signatures in parallel.
async function createRecords({ head, items, privateKey, concurrency = 32 } = {}) {
  if (!head || !Number.isSafeInteger(head.n) || !isHex(head.h, 64)) throw new Error('createRecords needs the head {n, h} to continue from.')
  const bodies = []
  let n = head.n, prev = head.h
  for (const it of items) {
    const b = _recordBody({ n: ++n, prev, kind: it.kind, f: it.f, ctx: it.ctx })
    bodies.push(b)
    prev = b.h
  }
  const sigs = new Array(bodies.length)
  await _pool(bodies.length, concurrency, async (i) => { sigs[i] = await signLink(privateKey, bodies[i].h) })
  return bodies.map((b, i) => _finish(b, sigs[i]))
}

// ---------------------------------------------------------------------------------------------------- parsing (3.1)
function _where(line, n) {
  if (line === 1) return 'Line 1 (header): '
  if (line == null) return ''
  return Number.isSafeInteger(n) && n >= 1 ? `Line ${line} (record ${n}): ` : `Line ${line}: `
}

function _problem(line, n, code, detail) {
  const msg = detail[0].toUpperCase() + detail.slice(1)
  return { line, n: Number.isSafeInteger(n) && n >= 1 && line !== 1 ? n : null, code, message: (line == null ? msg : _where(line, n) + detail) + '.', detail }
}

function _decode(input, problems) {
  if (typeof input === 'string') return input
  const bytes = _bytesOf(input)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    // find the lines that are not UTF-8, then go on with a lossy reading so every other problem is still found
    const lossy = new TextDecoder('utf-8', { ignoreBOM: true }), strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    let start = 0, line = 1
    for (let i = 0; i <= bytes.length; i++) {
      if (i === bytes.length || bytes[i] === 0x0a) {
        try { strict.decode(bytes.subarray(start, i)) } catch { problems.push(_problem(line, null, 'not-utf8', 'the line is not valid UTF-8 text')) }
        start = i + 1
        line++
      }
    }
    return lossy.decode(bytes)
  }
}

// Structure only: the lines, each parsed as JSON (obj, or null when it cannot be read), and the problems of form a
// line can have before its content is looked at (not UTF-8, carriage return, blank, not JSON, no final newline).
function parseLedger(input) {
  const problems = []
  const text = _decode(input, problems)
  const parts = text.split('\n')
  const tail = parts.pop()
  const raw = parts.map((t) => ({ t, nl: true }))
  if (tail !== '') raw.push({ t: tail, nl: false })
  const lines = []
  if (!raw.length) problems.push(_problem(null, null, 'empty', 'the ledger is empty: it has no header line'))
  for (let i = 0; i < raw.length; i++) {
    const line = i + 1
    let t = raw[i].t
    if (i === 0 && t.startsWith('\ufeff')) {
      problems.push(_problem(line, null, 'bom', 'the ledger starts with a byte order mark (perhaps added by an editor); a ledger starts with the header\'s "{"'))
      t = t.slice(1)
    }
    if (t.endsWith('\r')) {
      problems.push(_problem(line, null, 'crlf', 'the line ends with a carriage return (a Windows line ending, perhaps added by an editor or a copy); a ledger line ends with a newline only'))
      t = t.slice(0, -1)
    }
    if (t === '') {
      problems.push(_problem(line, null, 'blank', 'the line is blank; every line must hold one JSON object'))
      lines.push({ line, text: t, obj: null })
      continue
    }
    let obj = null, parsed = true
    try { obj = JSON.parse(t) } catch { parsed = false }
    const n = _isObj(obj) ? obj.n : null
    if (!parsed) problems.push(_problem(line, null, raw[i].nl ? 'json' : 'truncated', raw[i].nl ? 'the line is not valid JSON' : 'the line is cut off: it is not complete JSON and has no newline at the end (the ledger may have been cut short while a record was being written)'))
    else if (!_isObj(obj)) { problems.push(_problem(line, null, 'not-object', 'the line is not a JSON object')); obj = null }
    if (parsed && !raw[i].nl) problems.push(_problem(line, n, 'no-newline', 'the last line does not end with a newline, so it may be incomplete'))
    lines.push({ line, text: t, obj })
  }
  return { lines, header: lines.length ? lines[0].obj : null, records: lines.slice(1).map((l) => l.obj), problems }
}

// ---------------------------------------------------------------------------------------------- verification (3.7)
function _checkHeader(o, text, add) {
  const keys = Object.keys(o)
  const unknown = keys.filter((k) => !HEADER_KEYS.includes(k))
  const missing = HEADER_KEYS.filter((k) => k !== 'ctx' && !_own(o, k))
  if (_own(o, 'n') && _own(o, 'kind') && !_own(o, 'format')) {
    add('header-missing', 'this line is a record, not the header: the header line is missing')
    return false
  }
  if (unknown.length) add('key-unknown', `the header has ${unknown.length === 1 ? 'an unknown key' : 'unknown keys'} ${unknown.slice(0, 5).map((k) => _clip(k)).join(', ')}`)
  if (missing.length) add('key-missing', `the header's ${missing.length === 1 ? 'key' : 'keys'} ${missing.map((k) => `"${k}"`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing`)
  if (_own(o, 'format') && o.format !== FORMAT) add('header-format', `the format is ${_clip(String(o.format))}, not "${FORMAT}": this is not an Immutable QC ledger`)
  if (_own(o, 'version') && o.version !== FORMAT_VERSION) add('header-version', typeof o.version === 'number' ? `the ledger is format version ${o.version}; this tool reads version ${FORMAT_VERSION}` : `the version must be the number ${FORMAT_VERSION}`)
  if (_own(o, 'ledgerId') && !(typeof o.ledgerId === 'string' && _HEX32.test(o.ledgerId))) add('header-field', 'the ledger id must be 32 lowercase hex characters')
  if (_own(o, 'createdAt') && !isTime(o.createdAt)) add('header-field', 'the creation time must be a real UTC time written as YYYY-MM-DDTHH:mm:ss.sssZ')
  if (_own(o, 'station') && !_stationOk(o.station)) add('header-field', 'the station must be 1 to 64 characters with no "|" and no control character')
  if (_own(o, 'alg') && o.alg !== ALG) add('header-field', `the algorithm must be "${ALG}"`)
  const pkOk = typeof o.publicKey === 'string' && _HEX130.test(o.publicKey)
  if (_own(o, 'publicKey') && !pkOk) add('header-field', 'the public key must be 130 lowercase hex characters starting with 04')
  if (_own(o, 'keyId')) {
    if (!(typeof o.keyId === 'string' && _HEX16.test(o.keyId))) add('header-field', 'the key id must be 16 lowercase hex characters')
    else if (pkOk && keyIdOf(o.publicKey) !== o.keyId) add('header-keyid', 'the key id does not match the public key (it must be the first 16 hex of the SHA-256 of the public key)')
  }
  if (_own(o, 'g')) {
    if (!(typeof o.g === 'string' && _HEX64.test(o.g))) add('header-field', 'the genesis fingerprint g must be 64 lowercase hex characters')
    else if (['ledgerId', 'createdAt', 'station', 'alg', 'publicKey'].every((k) => typeof o[k] === 'string') && genesisOf(o) !== o.g) add('header-g', "the genesis fingerprint g does not match the header's sealed fields (ledger id, creation time, station, algorithm and public key)")
  }
  if (_own(o, 'sig')) {
    const sp = sigProblem(o.sig)
    if (sp) add(sp === 'high-s' ? 'sig-high-s' : 'sig-form', _sigText(sp))
  }
  if (_own(o, 'ctx') && !_isObj(o.ctx)) add('ctx-form', 'ctx (not sealed) must be a JSON object')
  if (!unknown.length && !missing.length && canonicalJSON(o) !== text) add('canonical', 'the line is not in its one canonical form (for example an extra space, another key order, an escaped character or a duplicate key)')
  return pkOk
}

function _sigText(sp) {
  return sp === 'high-s' ? 'the signature is in its high-S form, which is refused (a signature is accepted only in its low-S form)'
    : sp === 'range' ? 'the signature is not a valid P-256 signature (r or s is out of range)'
      : 'the signature must be 128 lowercase hex characters'
}

const _NONE = Object.freeze([])
const _CHUNK = 2048
const _yield = () => new Promise((resolve) => setTimeout(resolve, 0))
const _fieldOrder = (f, names) => { const k = Object.keys(f); if (k.length !== names.length) return false; for (let i = 0; i < k.length; i++) if (k[i] !== names[i]) return false; return true }

async function verifyLedger(input, { concurrency, onProgress, verifyBatch, batchSize = 1024 } = {}) {
  const batched = typeof verifyBatch === 'function'
  concurrency = Math.max(1, Math.floor(Number(concurrency)) || (batched ? 8 : 64))
  batchSize = Math.max(1, Math.floor(Number(batchSize)) || 1024)
  const parsed = parseLedger(input)
  const problems = parsed.problems.slice()
  const lines = parsed.lines
  let header = null, h0 = null, pubKey = null, keyUnusable = false
  const head = lines[0]
  if (head && head.obj) {
    header = head.obj
    const add = (code, detail) => problems.push(_problem(1, null, code, detail))
    const pkOk = _checkHeader(header, head.text, add)
    if (typeof header.g === 'string' && _HEX64.test(header.g)) h0 = header.g
    if (pkOk) {
      try { pubKey = await importPublicKeyHex(header.publicKey) } catch (e) {
        if (/secure page/.test(String(e && e.message))) throw e
        add('header-key', 'the public key is not a valid P-256 public key')
      }
    }
    if (pubKey && h0 && sigProblem(header.sig) === null && !(await _subtle().verify(_SIGALG, pubKey, fromHex(header.sig), fromHex(h0)))) {
      add('header-sig', "the header's signature does not verify with its public key")
    }
    if (!pubKey) keyUnusable = true
  }

  // Signatures are checked while the lines are: each record's check is queued as soon as its line is read, at most
  // `concurrency` at a time, and the loop yields every CHUNK lines so the checks (and a page's progress) can run.
  const total = lines.length - 1
  const subtle = pubKey ? _subtle() : null
  const queue = []
  let qi = 0, running = 0, done = 0, reported = -1, settle = null
  const report = () => { if (onProgress && done !== reported) { reported = done; onProgress(done, total) } }
  const one = (j, ok) => {
    if (ok === false) problems.push(_problem(j.line, j.n, 'sig', "the signature does not verify with the ledger's public key"))
    else if (ok !== true) problems.push(_problem(j.line, j.n, 'sig-error', 'the signature could not be checked (the check itself failed), so this record cannot be confirmed'))
    const before = done++
    if ((before >> 10) !== (done >> 10)) report()
  }
  const pump = () => {
    while (running < concurrency && qi < queue.length) {
      running++
      if (batched) {
        const end = Math.min(queue.length, qi + batchSize)
        const batch = queue.slice(qi, end)
        for (let k = qi; k < end; k++) queue[k] = null
        qi = end
        Promise.resolve().then(() => verifyBatch(header.publicKey, batch.map((j) => ({ h: j.h, sig: j.sig })))).then(
          (res) => { const okList = Array.isArray(res) && res.length === batch.length; batch.forEach((j, k) => one(j, okList ? res[k] : null)) },
          () => batch.forEach((j) => one(j, null)),
        ).then(() => { running--; pump() })
      } else {
        const j = queue[qi]
        queue[qi++] = null
        subtle.verify(_SIGALG, pubKey, _hexBytes(j.sig), _hexBytes(j.h)).then((ok) => one(j, ok), () => one(j, null)).then(() => { running--; pump() })
      }
    }
    if (settle && running === 0 && qi >= queue.length) settle()
  }
  report()
  let prevH = h0, lastN = 0, firstRecord = true
  for (let i = 1; i < lines.length; i++) {
    if (i % _CHUNK === 0) { pump(); report(); await _yield() }
    const { line, text, obj: o } = lines[i]
    // a blank line holds no record (the next one continues from the record before it); any other unreadable line
    // is taken to be a record that cannot be checked
    if (!o) { if (text !== '') { lastN++; prevH = null; firstRecord = false } done++; continue }
    const nOk = Number.isSafeInteger(o.n) && o.n >= 1
    const n = nOk ? o.n : null
    const add = (code, detail) => problems.push(_problem(line, n, code, detail))
    if (_own(o, 'format') && !_own(o, 'n')) add('header-again', 'this line is a header; only line 1 is the header')
    const keys = Object.keys(o)
    const exact = (keys.length === 7 || (keys.length === 8 && keys[7] === 'ctx')) && keys[0] === 'n' && keys[1] === 'kind' && keys[2] === 'f' && keys[3] === 'r' && keys[4] === 'prev' && keys[5] === 'h' && keys[6] === 'sig'
    const unknown = exact ? _NONE : keys.filter((k) => !RECORD_KEYS.includes(k))
    const missing = exact ? _NONE : RECORD_KEYS.filter((k) => k !== 'ctx' && !_own(o, k))
    if (unknown.length) add('key-unknown', `the record has ${unknown.length === 1 ? 'an unknown key' : 'unknown keys'} ${unknown.slice(0, 5).map((k) => _clip(k)).join(', ')}`)
    if (missing.length) add('key-missing', `the record's ${missing.length === 1 ? 'key' : 'keys'} ${missing.map((k) => `"${k}"`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing`)

    // the record number: one more than the record before it
    const expected = lastN + 1
    if (_own(o, 'n') && !nOk) add('n-form', 'the record number n must be a whole number from 1')
    else if (nOk && n !== expected) {
      if (lastN === 0) add('n-gap', `the first record must be number 1, not ${n}`)
      else if (n > expected) add('n-gap', `the record number jumps from ${lastN} to ${n}: ${n === expected + 1 ? `record ${expected} is` : `records ${expected} to ${n - 1} are`} missing`)
      else if (n === lastN) add('n-order', `the record number ${n} appears twice: a record was copied or inserted here`)
      else add('n-order', `the record number goes back from ${lastN} to ${n}: a record was moved or copied here`)
    }
    lastN = nOk ? n : expected

    const kindOk = typeof o.kind === 'string' && _own(KINDS, o.kind)
    if (_own(o, 'kind') && !kindOk) add('kind', `the kind ${_clip(String(o.kind))} is not one this format defines (${Object.keys(KINDS).join(', ')})`)
    let fieldsOk = false
    if (kindOk && _own(o, 'f')) {
      const fp = _fieldProblems(o.kind, o.f)
      for (const p of fp) add(p.code, p.text)
      fieldsOk = !fp.some((p) => p.code === 'f-form' || p.code === 'f-key-unknown' || p.code === 'f-key-missing')
      if (fieldsOk && !KINDS[o.kind].fields.every((k) => typeof o.f[k] === 'string')) fieldsOk = false
    }
    const rForm = typeof o.r === 'string' && _HEX64.test(o.r)
    const pForm = typeof o.prev === 'string' && _HEX64.test(o.prev)
    const hForm = typeof o.h === 'string' && _HEX64.test(o.h)
    if (_own(o, 'r') && !rForm) add('r-form', 'the fingerprint r must be 64 lowercase hex characters')
    if (_own(o, 'prev') && !pForm) add('prev-form', 'the previous link prev must be 64 lowercase hex characters')
    if (_own(o, 'h') && !hForm) add('h-form', 'the link h must be 64 lowercase hex characters')
    const sp = _own(o, 'sig') ? sigProblem(o.sig) : 'missing'
    if (sp && sp !== 'missing') add(sp === 'high-s' ? 'sig-high-s' : 'sig-form', _sigText(sp))
    if (_own(o, 'ctx') && !_isObj(o.ctx)) add('ctx-form', 'ctx (not sealed) must be a JSON object')
    if (!unknown.length && !missing.length && (!kindOk || fieldsOk)) {
      // canonical: the line is JSON.stringify of what it parses to, and its keys (and f's) are in the format's order
      let canon = exact && kindOk && JSON.stringify(o) === text && _fieldOrder(o.f, KINDS[o.kind].fields)
      if (!canon) { try { canon = canonicalJSON(o) === text } catch { canon = false } }
      if (!canon) add('canonical', 'the line is not in its one canonical form (for example an extra space, another key order, an escaped character or a duplicate key)')
    }

    // fingerprint, previous link, link
    const rCalc = kindOk && fieldsOk ? fingerprintOf(o.kind, o.f) : null
    if (rCalc && rForm && rCalc !== o.r) add('r', `the ${KINDS[o.kind].label} fingerprint does not match its sealed fields`)
    if (pForm && prevH !== null && o.prev !== prevH) {
      add('prev', prevH === h0 && firstRecord ? "it does not continue from the header: its previous link is not the header's genesis fingerprint g (a record was removed, inserted or moved here)"
        : 'it does not continue from the record before it: its previous link is not the link of the line before (a record was removed, inserted or moved here)')
    }
    if (hForm && nOk && (rCalc || rForm) && (prevH !== null || pForm)) {
      const base = prevH !== null ? prevH : o.prev
      const rUse = rCalc || o.r
      if (linkOf(base, rUse, n) !== o.h) {
        // name the link only when no other problem of this record explains it
        const alts = []
        for (const b of new Set([base, pForm ? o.prev : base])) for (const r of new Set([rUse, rForm ? o.r : rUse])) for (const k of new Set([n, expected])) alts.push(linkOf(b, r, k))
        if (!alts.includes(o.h)) add('h', 'the stored link h does not match the one recomputed from the previous link, the fingerprint and the record number')
      }
    }
    if (hForm && sp === null && pubKey) queue.push({ line, n, h: o.h, sig: o.sig })
    else done++
    prevH = hForm ? o.h : null
    firstRecord = false
  }
  if (keyUnusable && header && lines.length > 1) problems.push(_problem(1, null, 'sig-unchecked', "the records' signatures could not be checked, because the header's public key cannot be used"))
  await new Promise((resolve) => { settle = resolve; pump() })
  report()

  problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))
  const firstProblemLine = problems.length ? Math.max(1, problems[0].line ?? 1) : null
  const headerOk = !!header && (firstProblemLine === null || firstProblemLine > 1)
  const limit = firstProblemLine === null ? lines.length : firstProblemLine - 1
  const good = headerOk ? lines.slice(1, limit).map((l) => l.obj) : []
  const st = _state(good)
  const records = lines.slice(1).map((l) => l.obj)
  return {
    ok: problems.length === 0,
    header,
    headerOk,
    keyId: header && typeof header.keyId === 'string' ? header.keyId : null,
    records,
    recordCount: records.length,
    goodCount: good.length,
    firstProblemLine,
    problems,
    head: headerOk ? (good.length ? { n: good[good.length - 1].n, h: good[good.length - 1].h } : { n: 0, h: header.g }) : null,
    files: st.files,
    sessions: st.sessions,
    mcpSessions: st.mcpSessions,
    gaps: st.gaps,
    kinds: st.kinds,
  }
}

// per-path state, watch sessions and the gaps between them, from records that passed every check
function _state(good) {
  const st = { files: new Map(), sessions: [], mcpSessions: [], kinds: { file: 0, 'file-removed': 0, session: 0, reading: 0, step: 0, review: 0 } }
  for (let i = 0; i < good.length; i++) _stateAdd(st, good[i], i + 2)
  return { files: st.files, sessions: st.sessions, mcpSessions: st.mcpSessions, gaps: _gapsOf(st.sessions), kinds: st.kinds }
}

// One good record (on ledger line `line`) into the state {files, sessions, kinds}. The session that file records count
// toward and the open watch are read from the last session: a scan, or a watch not stopped yet, takes file records; a
// watch not stopped yet is open (a start or a scan ends it, uncleanly); a stop, or a stray stop, ends both. MCP server
// sessions (mcp-started, mcp-stopped) are kept apart in mcpSessions, by the same rule, and count the steps in them.
function _stateAdd(st, o, line) {
  const { files, sessions, kinds } = st
  const mcp = st.mcpSessions || (st.mcpSessions = [])
  const last = sessions.length ? sessions[sessions.length - 1] : null
  const open = last && last.open ? last : null
  const cur = last && !last.stray && (last.type === 'scan' || last.open) ? last : null
  const f = o.f
  kinds[o.kind]++
  if (o.kind === 'file' || o.kind === 'file-removed') {
    let e = files.get(f.path)
    if (!e) { e = { path: f.path, versions: [], latest: null }; files.set(f.path, e) }
    const v = { n: o.n, line, kind: o.kind, event: f.event, observedAt: f.observedAt }
    if (o.kind === 'file') { v.sha256 = f.sha256; v.bytes = f.bytes }
    if (o.ctx && o.ctx.modifiedAt !== undefined) v.modifiedAt = o.ctx.modifiedAt
    e.versions.push(v)
    e.latest = v
    if (cur) { cur.files++; cur.lastN = o.n; if (f.observedAt > cur.lastAt) cur.lastAt = f.observedAt }
  } else if (o.kind === 'step') {
    const m = mcp.length ? mcp[mcp.length - 1] : null
    if (m && m.open) { m.steps++; m.lastN = o.n; if (f.at > m.lastAt) m.lastAt = f.at }
  } else if (o.kind === 'session' && (f.event === 'mcp-started' || f.event === 'mcp-stopped')) {
    const m = mcp.length ? mcp[mcp.length - 1] : null
    const openM = m && m.open ? m : null
    if (f.event === 'mcp-started') {
      if (openM) { openM.clean = false; openM.open = false; openM.endedByN = o.n }
      mcp.push({ type: 'mcp', startN: o.n, start: f.at, stopN: null, stop: null, clean: null, open: true, endedByN: null, steps: 0, lastN: o.n, lastAt: f.at, station: f.station, agent: f.agent })
    } else if (openM) Object.assign(openM, { stopN: o.n, stop: f.at, clean: true, open: false, lastN: o.n })
    else mcp.push({ type: 'mcp', startN: null, start: null, stopN: o.n, stop: f.at, clean: false, open: false, endedByN: null, steps: 0, lastN: o.n, lastAt: f.at, station: f.station, agent: f.agent, stray: true })
  } else if (o.kind === 'session') {
    const ev = f.event
    if (ev === 'watch-started' || ev === 'scan') {
      if (open) { open.clean = false; open.open = false; open.endedByN = o.n }
      sessions.push({ type: ev === 'scan' ? 'scan' : 'watch', startN: o.n, start: f.at, stopN: null, stop: null, clean: ev === 'scan' ? true : null, open: ev !== 'scan', endedByN: null, files: 0, lastN: o.n, lastAt: f.at, station: f.station, agent: f.agent })
    } else if (ev === 'watch-stopped') {
      if (open) {
        Object.assign(open, { stopN: o.n, stop: f.at, clean: true, open: false, lastN: o.n })
        if (f.at > open.lastAt) open.lastAt = f.at
      } else {
        sessions.push({ type: 'watch', startN: null, start: null, stopN: o.n, stop: f.at, clean: false, open: false, endedByN: null, files: 0, lastN: o.n, lastAt: f.at, station: f.station, agent: f.agent, stray: true })
      }
    }
  }
}

function _gapsOf(sessions) {
  const gaps = []
  const real = sessions.filter((s) => !s.stray)
  for (let i = 0; i + 1 < real.length; i++) {
    const a = real[i], b = real[i + 1]
    const from = a.type === 'watch' && a.clean ? a.stop : a.lastAt
    gaps.push({ afterN: a.lastN, beforeN: b.startN, from, to: b.start, ms: Date.parse(b.start) - Date.parse(from) })
  }
  return gaps
}

// Brings a verified ledger up to date with records just appended to it, without reading or verifying the ledger again
// (the agent keeps `verified` in memory between polls; a poll never re-verifies the whole ledger). `verified` must have
// no problem, and the records must continue its head: each record's number, previous link, sealed fields, fingerprint
// and link are checked (its signature is not: the caller just made it). A list that fails changes nothing. Updates
// records, recordCount, goodCount, head, files, sessions, gaps and kinds in place, and returns `verified`.
function extendVerified(verified, records) {
  if (!verified || !verified.ok || !verified.head || verified.goodCount !== verified.recordCount) throw new Error('extendVerified needs a ledger that verified with no problem.')
  if (!Array.isArray(records)) throw new TypeError('extendVerified needs an array of records.')
  let { n, h } = verified.head
  for (const o of records) {
    const where = `Record ${_isObj(o) && Number.isSafeInteger(o.n) ? o.n : '?'}`
    if (!_isObj(o) || o.n !== n + 1) throw new Error(`${where} does not continue the head: the next record is number ${n + 1}.`)
    if (o.prev !== h) throw new Error(`${where} does not continue the head: its previous link is not the head's link.`)
    if (typeof o.kind !== 'string' || !_own(KINDS, o.kind)) throw new Error(`${where} has an unknown kind.`)
    const fp = _fieldProblems(o.kind, o.f)
    if (fp.length) throw new Error(`${where} is not valid: ${fp.map((x) => x.text).join('; ')}.`)
    if (fingerprintOf(o.kind, o.f) !== o.r || linkOf(h, o.r, o.n) !== o.h) throw new Error(`${where}'s fingerprint or link does not match its sealed fields.`)
    if (sigProblem(o.sig) !== null) throw new Error(`${where}'s signature is not a low-S signature of 128 hex characters.`)
    n = o.n
    h = o.h
  }
  if (!verified.mcpSessions) verified.mcpSessions = []
  for (const k of Object.keys(KINDS)) if (!_own(verified.kinds, k)) verified.kinds[k] = 0
  const st = { files: verified.files, sessions: verified.sessions, mcpSessions: verified.mcpSessions, kinds: verified.kinds }
  for (const o of records) {
    _stateAdd(st, o, verified.recordCount + 2)
    verified.records.push(o)
    verified.recordCount++
    verified.goodCount++
  }
  verified.head = { n, h }
  verified.gaps = _gapsOf(verified.sessions)
  return verified
}

// Whether a scan now is the first this ledger ever made (planSeal mode 'first', events `existing`): no file or removal
// record, no stopped watch, and at most one session start (the one the caller may have just written).
function isFirstScan(verified) {
  const k = verified.kinds
  if (k.file || k['file-removed']) return false
  const s = verified.sessions
  return s.length <= 1 && !s.some((x) => x.stopN !== null)
}

// ------------------------------------------------------------------------------------------------------- planSeal
function _fileMap(files) {
  if (files == null) return null
  let entries
  if (files instanceof Map) entries = [...files.entries()]
  else if (Array.isArray(files)) entries = files.map((x) => [x.path, x])
  else if (_isObj(files)) entries = Object.entries(files)
  else throw new TypeError('The file list must be a Map, an object or an array.')
  const m = new Map()
  for (const [p, v] of entries) {
    const why = validatePath(p)
    if (why) throw new Error(`The file list holds an invalid path (${why}): ${JSON.stringify(p)}. Use encodePath() on each relative path.`)
    if (v !== null && v !== undefined) {
      if (!_isObj(v) || !isHex(v.sha256, 64)) throw new Error(`The file list entry for ${p} needs its SHA-256 as 64 lowercase hex characters.`)
      const b = typeof v.bytes === 'bigint' ? String(v.bytes) : typeof v.bytes === 'number' && Number.isSafeInteger(v.bytes) && v.bytes >= 0 ? String(v.bytes) : v.bytes
      if (typeof b !== 'string' || !_DEC.test(b)) throw new Error(`The file list entry for ${p} needs its size in bytes.`)
      m.set(p, { ...v, bytes: b })
    } else m.set(p, null)
  }
  return m
}

// The records to seal now, so the agent and the app follow one diff rule: a file seen for the first time (or back
// after a removal) is new, a file whose SHA-256 differs from its latest sealed version is changed (a touched file
// with the same bytes is not sealed again), and a sealed file that is no longer present is removed. Events by mode
// (MODE_EVENTS): 'first' (the first scan of a new ledger: existing), 'watch' (seen while a watch runs: added,
// changed, removed), 'unwatched' (found by a later scan or watch start: the -unwatched forms). In mode 'first' a path
// that already has history gets the -unwatched event. Order: present files by path, then removals by path.
function planSeal(verified, files, { mode, station, observedAt, ignore } = {}) {
  const ev = MODE_EVENTS[mode]
  if (!ev || !_own(MODE_EVENTS, mode)) throw new Error("planSeal needs mode 'first', 'watch' or 'unwatched'.")
  if (!_stationOk(station)) throw new Error('The station must be 1 to 64 characters with no "|" and no control character.')
  if (!isTime(observedAt)) throw new Error('observedAt must be a real UTC time written as YYYY-MM-DDTHH:mm:ss.sssZ.')
  const present = _fileMap(files) || new Map()
  const ig = ignoreMatcher(ignore)
  const skip = (p) => isNeverDataPath(p) || ig(p)
  const state = verified.files
  const out = []
  for (const p of [...present.keys()].sort(_cmp)) {
    const v = present.get(p)
    if (v === null || skip(p)) continue
    const e = state.get(p), latest = e && e.latest
    let event
    if (!latest || latest.kind === 'file-removed') event = mode === 'first' && e ? 'added-unwatched' : ev[0]
    else if (latest.sha256 !== v.sha256) event = ev[1]
    else continue
    const at = v.observedAt !== undefined ? v.observedAt : observedAt
    if (!isTime(at)) throw new Error(`The observation time of ${p} must be a real UTC time written as YYYY-MM-DDTHH:mm:ss.sssZ.`)
    const item = { kind: 'file', f: { station, path: p, sha256: v.sha256, bytes: v.bytes, observedAt: at, event } }
    if (v.modifiedAt !== undefined) item.ctx = { modifiedAt: v.modifiedAt }
    out.push(item)
  }
  const gone = [...state.values()].filter((e) => e.latest.kind === 'file' && !present.has(e.path) && !skip(e.path)).map((e) => e.path).sort(_cmp)
  for (const p of gone) out.push({ kind: 'file-removed', f: { station, path: p, observedAt, event: ev[2] } })
  return out
}

const _cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// ---------------------------------------------------------------------------------------------------- audit (3.8)
function parseHead(s) {
  if (_isObj(s) && Number.isSafeInteger(s.n) && s.n >= 0 && isHex(s.h, 64)) return { n: s.n, h: s.h }
  const m = typeof s === 'string' && /^\s*(0|[1-9][0-9]*):([0-9a-fA-F]{64})\s*$/.exec(s)
  if (!m || !Number.isSafeInteger(Number(m[1]))) throw new Error('A head is written as <record number>:<64 hex link>, for example 12:9f86d081….')
  return { n: Number(m[1]), h: m[2].toLowerCase() }
}

function formatHead(head) {
  return `${head.n}:${head.h}`
}

const _STATES = ['match', 'changed', 'missing', 'removed', 'back after removal', 'not sealed', 'not checked', 'excluded']

function audit(verified, files, opts = {}) {
  return _auditOne(verified, files, opts, null)
}

// Whether record n of a verified ledger still has link h (n = 0: the genesis g), as {ok, message}: the check behind
// expectHead, expectHeads and pins. A ledger that has grown since still matches.
function _headCheck(verified, exp, what = 'pinned head') {
  const H = verified.header
  const rec = exp.n === 0 ? null : verified.records[exp.n - 1]
  const actual = exp.n === 0 ? (H && H.g) : rec && rec.n === exp.n ? rec.h : null
  if (!H) return { ok: false, message: `The ${what} could not be checked, because the ledger has no readable header.` }
  if (exp.n > verified.recordCount) return { ok: false, message: `The ${what} is record ${exp.n}, but the ledger has only ${_plural(verified.recordCount, 'record', 'records')}: records were removed from its end, or the head belongs to another ledger.` }
  if (exp.n > verified.goodCount && !(exp.n === 0 && verified.headerOk)) return { ok: false, message: `The ${what} is record ${exp.n}, which comes after the first problem in the ledger, so it cannot be confirmed.` }
  if (actual !== exp.h) return { ok: false, message: `Record ${exp.n}'s link is ${actual}, not the ${what.replace(/ head$/, '')} ${exp.h}: the ledger was rewritten since the head was pinned, or the head belongs to another ledger.` }
  return { ok: true, message: `Record ${exp.n}'s link matches the ${what}${verified.goodCount > exp.n ? ` (the ledger has grown since, to ${_plural(verified.goodCount, 'record', 'records')})` : ''}.` }
}

// The file changes that put an audit in review: each sealed path with more than one version (changed after its first
// seal), and each recorded removal, unless the path matches allowChanges. Returns {groups, allowed}.
function _changeReview(verified, allow, ledgerId, skip = () => false) {
  const changed = [], changedRecs = [], removed = [], removedRecs = [], allowed = []
  for (const e of [...verified.files.values()].sort((x, y) => _cmp(x.path, y.path))) {
    if (skip(e.path)) continue
    const fv = e.versions.filter((v) => v.kind === 'file')
    const rem = e.versions.filter((v) => v.kind === 'file-removed')
    if (fv.length < 2 && !rem.length) continue
    const later = fv.slice(1)
    const ok = allow(e.path)
    if (fv.length > 1) {
      const text = `${e.path}: ${fv.length} versions (records ${fv.map((v) => v.n).join(', ')}); ${later.map((v) => `${v.event} in record ${v.n}, ${_when(v.observedAt)}`).join('; ')}`
      if (ok) allowed.push(text)
      else { changed.push(text); for (const v of later) changedRecs.push({ ledgerId, n: v.n }) }
    }
    for (const v of rem) {
      const text = `${e.path}: ${v.event} in record ${v.n}, ${_when(v.observedAt)}`
      if (ok) allowed.push(text)
      else { removed.push(text); removedRecs.push({ ledgerId, n: v.n }) }
    }
  }
  const groups = []
  if (changed.length) groups.push({ code: 'sealed-more-than-once', message: `${_plural(changed.length, 'file was', 'files were')} changed after ${changed.length === 1 ? 'it was' : 'they were'} first sealed (each change is recorded).`, count: changed.length, items: changed, records: changedRecs })
  if (removed.length) groups.push({ code: 'removed', message: `${_plural(removed.length, 'file was', 'files were')} removed (each removal is recorded).`, count: removed.length, items: removed, records: removedRecs })
  return { groups, allowed }
}

// many (auditMany only): {covered: paths (step inputs and outputs of this ledger) that are not listed as "not sealed",
// nested: paths under the root that belong to other ledgers}; auditMany adds files-not-checked and no-pinned-head itself.
function _auditOne(verified, files, { expectHead, expectKeyId, allowChanges, strict = false, auditedAt, where = 'command line', tool, ignore, folder, paired = false, ledgerPath = null } = {}, many = null) {
  const present = _fileMap(files)
  const checked = present !== null
  const ig = ignoreMatcher(ignore)
  const covered = many ? many.covered : null
  const nested = many && many.nested && many.nested.length ? many.nested : null
  const inNested = (p) => !!nested && nested.some((x) => p === x || p.startsWith(x + '/'))
  const copyOf = many && many.copyOf ? many.copyOf : null
  // why a sealed path is left out of this audit now (null: it is not)
  const leftOut = (p) => (isNeverDataPath(p) ? "a ledger's own file, never data" : copyOf ? `a copy of ${copyOf}'s ledger, checked there` : inNested(p) ? "inside another ledger's folder" : ig(p) ? 'it matches an ignore pattern' : null)
  const allow = _globMatcher(allowChanges, 'A pattern of files expected to change')
  const H = verified.header
  const ledgerId = H && typeof H.ledgerId === 'string' ? H.ledgerId : null
  const problems = verified.problems.map((p) => ({ code: p.code, line: p.line, n: p.n, message: p.message }))
  const ledgerProblems = problems.length
  const fileProblems = [], notes = []
  const out = []
  const c = { sealed: verified.files.size, match: 0, changed: 0, missing: 0, removed: 0, backAfterRemoval: 0, notSealed: 0, notChecked: 0, excluded: 0 }
  let bytesChecked = 0, filesChecked = 0
  const unwatched = [], back = [], unread = [], excluded = []
  const skipped = new Set()

  for (const e of verified.files.values()) {
    const fv = e.versions.filter((v) => v.kind === 'file')
    const latest = e.latest
    const lastFile = fv[fv.length - 1] || null
    const why = leftOut(e.path)
    if (why) skipped.add(e.path)
    const cur = checked && !why ? (present.has(e.path) ? present.get(e.path) : undefined) : undefined
    let state, matchesN = null
    if (why) state = latest.kind === 'file' ? 'excluded' : 'removed'
    else if (!checked) state = latest.kind === 'file' ? 'not checked' : 'removed'
    else if (cur === null) state = 'not checked'
    else if (latest.kind === 'file') {
      if (cur === undefined) state = 'missing'
      else if (cur.sha256 === latest.sha256) state = 'match'
      else {
        state = 'changed'
        for (let i = fv.length - 2; i >= 0; i--) if (fv[i].sha256 === cur.sha256) { matchesN = fv[i].n; break }
      }
    } else {
      state = cur === undefined ? 'removed' : 'back after removal'
      if (cur) for (let i = fv.length - 1; i >= 0; i--) if (fv[i].sha256 === cur.sha256) { matchesN = fv[i].n; break }
    }
    if (cur) { bytesChecked += Number(cur.bytes); filesChecked++ }
    const row = {
      path: e.path, state, versions: fv.length,
      latest: { n: latest.n, kind: latest.kind, event: latest.event, observedAt: latest.observedAt },
      sealed: lastFile ? { n: lastFile.n, sha256: lastFile.sha256, bytes: lastFile.bytes, observedAt: lastFile.observedAt } : null,
      present: cur ? { sha256: cur.sha256, bytes: cur.bytes } : null,
      matchesN,
      records: e.versions.map((v) => v.n),
    }
    out.push(row)
    if (state === 'match') c.match++
    else if (state === 'changed') {
      c.changed++
      fileProblems.push({ code: 'changed', path: e.path, n: latest.n, message: `${e.path} changed since it was sealed in record ${latest.n}${matchesN ? `; it matches the earlier version sealed in record ${matchesN}` : ''}.` })
    } else if (state === 'missing') {
      c.missing++
      fileProblems.push({ code: 'missing', path: e.path, n: latest.n, message: `${e.path} is missing: it was sealed in record ${latest.n}, and no removal was recorded.` })
    } else if (state === 'removed') c.removed++
    else if (state === 'back after removal') { c.backAfterRemoval++; back.push(`${e.path}: removed in record ${latest.n}, present again and not sealed since${matchesN ? ` (it matches the version sealed in record ${matchesN})` : ''}`) }
    else if (state === 'not checked') { c.notChecked++; if (checked) unread.push(`${e.path}: present, but not checked (it could not be read, or another name in a different Unicode form maps to it)`) }
    else if (state === 'excluded') { c.excluded++; excluded.push(`${e.path}: sealed in record ${latest.n}, now left out (${why})`) }
    if (!why) for (const v of e.versions) if (v.event.endsWith('-unwatched')) unwatched.push(`${e.path}: ${v.event} in record ${v.n}, found ${_when(v.observedAt)}`)
  }
  const notSealed = []
  if (checked) {
    for (const [p, v] of present) {
      if (verified.files.has(p) || isNeverDataPath(p) || inNested(p) || ig(p)) continue
      if (covered && covered.has(p)) { if (v) { bytesChecked += Number(v.bytes); filesChecked++ } continue }
      c.notSealed++
      if (v) { bytesChecked += Number(v.bytes); filesChecked++ }
      notSealed.push(p)
      out.push({ path: p, state: 'not sealed', versions: 0, latest: null, sealed: null, present: v ? { sha256: v.sha256, bytes: v.bytes } : null, matchesN: null, records: [] })
    }
  }
  out.sort((a, b) => _cmp(a.path, b.path))
  fileProblems.sort((a, b) => _cmp(a.path, b.path))

  // expectations
  const expectations = {}
  if (expectHead !== undefined && expectHead !== null && expectHead !== '') {
    let exp = null, ok = false, message
    try { exp = parseHead(expectHead) } catch (e) { message = `The pinned head could not be read: ${e.message}` }
    if (exp) ({ ok, message } = _headCheck(verified, exp))
    expectations.head = { expected: exp ? formatHead(exp) : String(expectHead), ok, message }
    if (!ok) fileProblems.unshift({ code: 'expect-head', message })
  }
  if (expectKeyId !== undefined && expectKeyId !== null && expectKeyId !== '') {
    const want = String(expectKeyId).trim().toLowerCase()
    const have = verified.keyId
    const ok = !!have && have === want
    const message = ok ? `The ledger's key id is the expected ${want}.` : `The ledger's key id is ${have || 'unknown'}, not the expected ${want}: it was signed with another key.`
    expectations.keyId = { expected: want, ok, message }
    if (!ok) fileProblems.unshift({ code: 'expect-key', message })
  }
  const expectFails = Object.values(expectations).filter((x) => !x.ok).length

  // for review: recorded changes and removals (unless expected to change)
  const { groups: forReview, allowed } = _changeReview(verified, allow, ledgerId, (p) => skipped.has(p))
  // sealed files present that could not be checked, and (one ledger on its own) sealed files with no folder to check
  if (unread.length) forReview.push({ code: 'not-checked', message: `${_plural(unread.length, 'sealed file is', 'sealed files are')} present but could not be checked (unreadable, or another name in a different Unicode form maps to ${unread.length === 1 ? 'it' : 'them'}).`, count: unread.length, items: unread, records: [] })
  const live = [...verified.files.values()].filter((e) => e.latest.kind === 'file' && !skipped.has(e.path)).length
  if (!checked && !many && live) forReview.push({ code: 'files-not-checked', message: `The ledger seals ${_plural(live, 'file', 'files')}, but no folder was checked against it.`, count: 1, items: [`the ledger seals ${_plural(live, 'file', 'files')}, but no folder was checked against it`], records: [] })
  const pf = paired && !many ? _pairedFolder(verified, present, ig) : null
  if (pf) forReview.push({ code: 'paired-folder-unsure', message: _PAIRED_TEXT(1), count: 1, items: [_pairedItem(pf, ledgerPath, ledgerPath || (ledgerId ? `ledger ${ledgerId}` : 'the ledger'))], records: [] })

  // notes
  const note = (code, message, items) => notes.push({ code, message, count: items.length, items })
  if (unwatched.length) note('unwatched', `${_plural(unwatched.length, 'change was', 'changes were')} found by a later scan: ${unwatched.length === 1 ? 'it' : 'they'} happened while nothing was watching, so ${unwatched.length === 1 ? 'its' : 'their'} time is unknown.`, unwatched)
  if (notSealed.length) note('not-sealed', `${_plural(notSealed.length, 'file is', 'files are')} present but never sealed${verified.firstProblemLine ? ` by the records before the first problem (line ${verified.firstProblemLine})` : ''}.`, notSealed)
  if (back.length) note('back-after-removal', `${_plural(back.length, 'file is', 'files are')} present again after ${back.length === 1 ? 'its' : 'their'} removal was recorded, and not sealed since.`, back)
  if (excluded.length) note('excluded-after-seal', `${_plural(excluded.length, 'sealed file is', 'sealed files are')} now left out of the audit (a ledger's own file, inside another ledger's folder, or ignored), so ${excluded.length === 1 ? 'it was' : 'they were'} not checked.`, excluded)
  const mcpS = verified.mcpSessions || []
  const unclean = [...verified.sessions.filter((s) => s.type === 'watch' && s.clean === false), ...mcpS.filter((s) => s.clean === false)]
  if (unclean.length) {
    const what = (s) => (s.type === 'mcp' ? 'MCP server session' : 'watch')
    const noun = unclean.some((s) => s.type === 'mcp') ? ['session', 'sessions'] : ['watch session', 'watch sessions']
    note('unclean-stop', `${_plural(unclean.length, noun[0], noun[1])} did not end cleanly (no stop record before the next start: for example a crash, a forced quit or a power loss).`,
      unclean.map((s) => (s.stray ? `record ${s.stopN} stops ${s.type === 'mcp' ? 'an MCP server session' : 'a watch'} that has no start record` : `the ${what(s)} started in record ${s.startN} (${_when(s.start)}) has no stop record before record ${s.endedByN}`)))
  }
  if (verified.gaps.length) note('gaps', `Nothing was watching during ${_plural(verified.gaps.length, 'period', 'periods')} between sessions; changes made then are sealed with an -unwatched event and an unknown time.`,
    verified.gaps.map((g) => `from ${_when(g.from)} to ${_when(g.to)} (${formatDuration(g.ms)}), between record ${g.afterN} and record ${g.beforeN}`))
  if (!many && !expectations.head) note('no-pinned-head', _NO_PIN_TEXT, [verified.head ? `the head now is ${formatHead(verified.head)}` : 'the ledger has no readable head'])

  const failing = ledgerProblems + c.changed + c.missing + expectFails
  const verdict = failing || (strict && (forReview.length || notes.length)) ? 'fail' : forReview.length ? 'review' : 'pass'
  const patterns = allowChanges == null ? [] : Array.isArray(allowChanges) ? allowChanges.slice() : [allowChanges]
  const report = {
    format: AUDIT_FORMAT,
    version: 1,
    verdict,
    summary: '',
    strict: !!strict,
    filesChecked: checked,
    counts: { ...c, records: verified.recordCount, goodRecords: verified.goodCount, problems: ledgerProblems + fileProblems.length, ledgerProblems, review: forReview.length, reviewItems: forReview.reduce((a, g) => a + g.count, 0), notes: notes.length, filesRead: filesChecked, bytesRead: bytesChecked },
    problems: [...problems, ...fileProblems],
    forReview,
    notes,
    allowChanges: { patterns, matched: allowed },
    ledger: {
      ledgerId,
      station: H && typeof H.station === 'string' ? H.station : null,
      keyId: verified.keyId,
      publicKey: H && typeof H.publicKey === 'string' ? H.publicKey : null,
      alg: H && typeof H.alg === 'string' ? H.alg : null,
      createdAt: H && typeof H.createdAt === 'string' ? H.createdAt : null,
      formatVersion: H ? H.version : null,
      intact: ledgerProblems === 0,
      records: verified.recordCount,
      goodRecords: verified.goodCount,
      firstProblemLine: verified.firstProblemLine,
      head: verified.head,
      kinds: verified.kinds,
      role: _roleOf(verified),
      ctx: H && _isObj(H.ctx) ? H.ctx : null,
    },
    sessions: verified.sessions.map((s) => ({ type: s.type, startN: s.startN, start: s.start, stopN: s.stopN, stop: s.stop, clean: s.clean, open: s.open, endedByN: s.endedByN, files: s.files, station: s.station, agent: s.agent })),
    mcpSessions: mcpS.map((s) => ({ type: s.type, startN: s.startN, start: s.start, stopN: s.stopN, stop: s.stop, clean: s.clean, open: s.open, endedByN: s.endedByN, steps: s.steps, station: s.station, agent: s.agent })),
    gaps: verified.gaps,
    expectations,
    files: out,
    method: {
      recomputed: checked
        ? ['the header: key id, genesis fingerprint and signature', "every record: fingerprint, link and signature (ECDSA P-256 with SHA-256, low-S only)", `the SHA-256 of every file present (${_plural(filesChecked, 'file', 'files')}, ${formatBytes(bytesChecked)})`]
        : ['the header: key id, genesis fingerprint and signature', "every record: fingerprint, link and signature (ECDSA P-256 with SHA-256, low-S only)", 'the files were not checked (the audit covers the ledger only)'],
      format: `${FORMAT} version ${FORMAT_VERSION}`,
      tool: tool || `immutableqc-core/${VERSION}`,
      core: VERSION,
      auditedAt: auditedAt || new Date().toISOString(),
      where: where === 'browser' ? 'in a browser' : 'on the command line',
    },
    rerun: [],
  }
  report.summary = _summary(report, expectations)
  const pin = verified.head && verified.head.n > 0 ? formatHead(verified.head) : null
  report.rerun = [
    'In a browser: open immutableqc.com/app/ and drop the data folder. Every file is read in the browser; nothing is uploaded.',
    _commandLine(folder, '<data folder>', `${pin ? ` --expect-head ${pin}` : ''}${verified.keyId ? ` --expect-key ${verified.keyId}` : ''}`, patterns),
    pin ? `Pin the head ${pin} somewhere else (an email, an ELN entry, a printout). A later audit with --expect-head shows whether the ledger was rewritten from the start or cut short since.` : 'Pin the head once the ledger has records (iqc head), to expose a later rewrite.',
  ]
  return report
}

// The re-run command is copied into bash, zsh, cmd or PowerShell, so a name goes in only when every character is literal
// in all four ([A-Za-z0-9._/@%+=:,-]); a pattern may also hold * ? and spaces, in double quotes. Anything else is
// written as a placeholder (<folder>, <pattern>) with a line saying what to put there.
const _SAFE_ARG = /^[A-Za-z0-9._/@%+=:,-]+$/
const _shellArg = (s) => (typeof s === 'string' && _SAFE_ARG.test(s) ? s : null)
const _patternArg = (g) => (_shellArg(g) || (typeof g === 'string' && /^[A-Za-z0-9._/@%+=:,*? -]+$/.test(g) && g.trim() ? `"${g}"` : null))
function _commandLine(folder, fallback, rest, patterns) {
  const subs = []
  let dir = fallback
  if (folder) { dir = _shellArg(folder); if (!dir) { dir = '<folder>'; subs.push("<folder> with the folder's path") } }
  let pats = ''
  for (const g of patterns) {
    const a = _patternArg(g)
    if (a) pats += ` --allow-changes ${a}`
    else { pats += ' --allow-changes <pattern>'; if (!subs.includes('<pattern> with the pattern')) subs.push('<pattern> with the pattern') }
  }
  return `On the command line${subs.length ? ` (replace ${_joinList(subs)})` : ''}: node iqc.mjs audit ${dir}${rest}${pats}`
}
const _NO_PIN_TEXT = 'Records removed from the end of a ledger show only against a pinned head (--pin-file or --expect-head).'
const _GONE_TEXT = 'Its ledger file is not where an audit finds one (ImmutableQC/ledger.jsonl in the folder it seals, or a file named *.ledger.jsonl): it was renamed or moved, deleted, or started over. Give a renamed one, or one kept elsewhere, with --ledger <file> (in the app, drop it with the folder).'
const _when = (iso) => (typeof iso === 'string' && iso.length >= 19 ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC` : String(iso))

function _joinList(parts) {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

// N2: a ledger the caller paired with a folder by its files may be checked against the wrong folder when a folder
// inside holds files at as many of its sealed paths, some with other bytes (originals copied to the top hide a changed
// file in the folder it seals). Paths it seals, identical copies and folders with fewer of its paths do not count.
function _pairedFolder(verified, present, ig, nested = []) {
  if (!present) return null
  const live = new Map()
  for (const e of verified.files.values()) if (e.latest.kind === 'file' && !isNeverDataPath(e.path)) live.set(e.path, e.latest)
  if (!live.size) return null
  const at = [...live.keys()].filter((p) => present.has(p)).length
  const by = new Map()
  for (const [p, x] of present) {
    if (verified.files.has(p) || isNeverDataPath(p) || ig(p) || nested.some((d) => p === d || p.startsWith(d + '/'))) continue
    for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) {
      const s = live.get(p.slice(i + 1))
      if (!s) continue
      let c = by.get(p.slice(0, i))
      if (!c) by.set(p.slice(0, i), (c = { n: 0, differ: [] }))
      c.n++
      if (!x || x.sha256 !== s.sha256 || x.bytes !== String(s.bytes)) c.differ.push(p)
    }
  }
  const qs = [...by].filter(([, c]) => c.n >= at && c.differ.length).sort((a, b) => b[1].n - a[1].n || b[1].differ.length - a[1].differ.length || (a[0] < b[0] ? -1 : 1))
  return qs.length ? { d: qs[0][0], c: qs[0][1], at, live: live.size, qs } : null
}
function _pairedItem({ d, c, at, live, qs }, ledgerPath, name) {
  const shown = c.differ.slice(0, 3).join(', ') + (c.differ.length > 3 ? ` and ${formatCount(c.differ.length - 3)} more` : '')
  const also = qs.length > 1 ? ` ${_plural(qs.length - 1, 'other folder holds', 'other folders hold')} them too: ${_joinList(qs.slice(1, 4).map((q) => q[0]))}${qs.length > 4 ? ' and more' : ''}.` : ''
  return `${d} holds files at ${formatCount(c.n)} of the ${_plural(live, 'sealed path', 'sealed paths')} (the audited folder holds ${formatCount(at)}), ${formatCount(c.differ.length)} with other bytes than sealed (${shown}): if ${name} seals ${d}, ${c.differ.length === 1 ? 'it changed since it was' : 'they changed since they were'} sealed. Audit that folder with it: iqc audit <folder>/${_shellArg(d) || '<subfolder>'} --ledger ${_shellArg(ledgerPath) || '<file>'}.${also}`
}
const _PAIRED_TEXT = (k) => `${_plural(k, 'ledger was', 'ledgers were')} paired with the audited folder by the files ${k === 1 ? 'it seals' : 'they seal'}, while a folder inside holds files at as many of ${k === 1 ? 'its' : 'their'} sealed paths, some of them with other bytes: that folder may be the one ${k === 1 ? 'it seals' : 'they seal'}.`

// the phrase of one group for review, in a verdict sentence
const _REVIEW_PHRASE = {
  'sealed-more-than-once': (k) => `${_plural(k, 'file was', 'files were')} changed after ${k === 1 ? 'it was' : 'they were'} first sealed`,
  removed: (k) => `${_plural(k, 'file was', 'files were')} removed`,
  'untraced-input': (k) => `${_plural(k, 'agent step', 'agent steps')} used inputs nothing measured`,
  'input-changed-after-use': (k) => `${_plural(k, 'agent step', 'agent steps')} used a file that was sealed again later`,
  'step-cycle': (k) => `${_plural(k, 'agent step is', 'agent steps are')} part of a cycle of steps`,
  'review-rejected': (k) => `${_plural(k, 'agent step was', 'agent steps were')} rejected by a reviewer`,
  'review-question': (k) => `${_plural(k, 'agent step was', 'agent steps were')} questioned by a reviewer`,
  'not-checked': (k) => `${_plural(k, 'sealed file', 'sealed files')} could not be checked`,
  'files-not-checked': (k) => `${_plural(k, 'ledger seals', 'ledgers seal')} files that no folder was checked against`,
  'outputs-not-checked': (k) => `${_plural(k, 'agent output', 'agent outputs')} could not be checked`,
  'no-inputs': (k) => `${_plural(k, 'agent step names', 'agent steps name')} no inputs`,
  'duplicate-ledger': (k) => `${_plural(k, 'ledger is a copy', 'ledgers are copies')} of another ledger (the same ledger id)`,
  'paired-folder-unsure': (k) => `${_plural(k, 'ledger was', 'ledgers were')} paired with a folder that may not be the one ${k === 1 ? 'it seals' : 'they seal'}`,
  'station-keys-not-listed': (k) => `inputs were counted as measured from ${_plural(k, 'key', 'keys')} not listed with --station-key`,
}
function _reviewSentence(groups) {
  const parts = groups.map((g) => (_REVIEW_PHRASE[g.code] ? _REVIEW_PHRASE[g.code](g.count) : g.message.replace(/\.$/, '')))
  const filesOnly = groups.every((g) => g.code === 'sealed-more-than-once' || g.code === 'removed')
  return `Review: ${_joinList(parts)}. ${filesOnly ? 'Each change is recorded.' : 'Each is recorded below.'}`
}

function _strictPart(c) {
  const rv = c.review || 0, nt = c.notes || 0
  const what = rv && nt ? `${_plural(rv, 'item for review', 'items for review')} and ${_plural(nt, 'note', 'notes')} count`
    : rv ? _plural(rv, 'item for review counts', 'items for review count') : _plural(nt, 'note counts', 'notes count')
  return `${what} as ${rv + nt === 1 ? 'a failure' : 'failures'} in strict mode`
}

// what a pass says of the sealed files: only what was checked ("N of M" when some were not checked or left out)
function _passFiles(c) {
  const off = (c.notChecked || 0) + (c.excluded || 0)
  if (!off) return c.match === 0 ? null : c.match === 1 ? '1 file matches its seal' : `all ${formatCount(c.match)} files match their seals`
  const why = [c.notChecked ? `${formatCount(c.notChecked)} not checked` : '', c.excluded ? `${formatCount(c.excluded)} left out` : ''].filter(Boolean).join(', ')
  if (c.match === 0) return off === 1 ? `the sealed file was not checked (${why})` : `none of the ${formatCount(off)} sealed files was checked (${why})`
  return `${formatCount(c.match)} of ${_plural(c.match + off, 'sealed file', 'sealed files')} ${c.match === 1 ? 'matches its seal' : 'match their seals'} (${why})`
}

function _summary(r, exp) {
  const c = r.counts
  if (r.verdict === 'pass') {
    const tail = c.notes ? ` (${_plural(c.notes, 'note', 'notes')})` : ''
    if (!r.filesChecked) return `Pass: the ledger is intact (${_plural(c.records, 'record', 'records')} checked); ${c.sealed ? 'every sealed file is recorded as removed or left out' : 'it seals no files'}${tail}.`
    if (c.sealed === 0) return `Pass: the ledger is intact, and it seals no files yet${tail}.`
    const files = _passFiles(c)
    return files ? `Pass: ${files}, and the ledger is intact${tail}.` : `Pass: the ledger is intact, and every sealed file is recorded as removed${tail}.`
  }
  if (r.verdict === 'review') return _reviewSentence(r.forReview)
  const parts = []
  if (c.changed) parts.push(`${_plural(c.changed, 'file', 'files')} changed since ${c.changed === 1 ? 'it was' : 'they were'} sealed`)
  if (c.missing) parts.push(`${_plural(c.missing, 'file is', 'files are')} missing`)
  if (c.ledgerProblems) parts.push(`the ledger has ${_plural(c.ledgerProblems, 'problem', 'problems')}`)
  if (exp.head && !exp.head.ok) parts.push('the pinned head does not match')
  if (exp.keyId && !exp.keyId.ok) parts.push('the key id is not the expected one')
  if (r.strict && (c.notes || c.review)) parts.push(_strictPart(c))
  return `Fail: ${_joinList(parts)}.`
}

// ------------------------------------------------------------------------------------------ steps and reviews (B)
// The records an agent or a reviewer appends, checked as verifyLedger would check them. inputs and outputs:
// [{path, sha256, bytes}] with path encoded as in 3.2 (or rawPath, encoded here); an exact duplicate is left out.
function planStep({ station, actor, tool, action, inputs = [], outputs = [], at } = {}) {
  const f = {
    station, actor, tool: tool === undefined || tool === null || tool === '' ? '-' : tool, action,
    inputs: encodeRefList(inputs || []), outputs: encodeRefList(outputs || []), at: at || new Date().toISOString(),
  }
  _checkFields('step', f)
  return { kind: 'step', f }
}

// subjects: [{ledgerId, n, h}] or encoded record references; note: text, or empty / missing for none ("-")
function planReview({ station, reviewer, subjects = [], decision, note, at } = {}) {
  const f = {
    station, reviewer, subjects: encodeSubjectList(subjects || []), decision,
    note: note === undefined || note === null || note === '' ? '-' : note, at: at || new Date().toISOString(),
  }
  _checkFields('review', f)
  return { kind: 'review', f }
}

// ---------------------------------------------------------------------------------------- ledger discovery (C)
const _DISCOVER_DEPTH = 6

// The ledgers in a dropped or walked folder, from its relative file paths (raw, "/" between segments): every
// ImmutableQC/ledger.jsonl with at most 6 folders above its ImmutableQC folder (root: the folder holding ImmutableQC,
// '' for the top), and every file named *.ledger.jsonl with at most 6 folders above it (root: null, no file root).
// Each ledger with a root also gets `nested`: the roots of the other ledgers inside it, relative to its root (so a
// caller can leave their files out of this ledger's file map). Sorted by ledgerPath.
function discoverLedgers(paths) {
  if (!Array.isArray(paths) && !(paths && typeof paths[Symbol.iterator] === 'function')) throw new TypeError('discoverLedgers needs a list of relative file paths.')
  const seen = new Set(), out = []
  for (let p of paths) {
    if (typeof p !== 'string') continue
    p = p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
    if (seen.has(p)) continue
    seen.add(p)
    const segs = p.split('/')
    if (segs.some((s) => s === '' || s === '.' || s === '..')) continue
    const name = segs[segs.length - 1]
    if (name === LEDGER_FILE && segs.length >= 2 && segs[segs.length - 2] === LEDGER_DIR) {
      if (segs.length - 2 <= _DISCOVER_DEPTH) out.push({ ledgerPath: p, root: segs.slice(0, -2).join('/') })
    } else if (name.length > '.ledger.jsonl'.length && name.endsWith('.ledger.jsonl')) {
      if (segs.length - 1 <= _DISCOVER_DEPTH) out.push({ ledgerPath: p, root: null })
    }
  }
  out.sort((a, b) => _cmp(a.ledgerPath, b.ledgerPath))
  const roots = out.filter((x) => x.root !== null).map((x) => x.root)
  for (const x of out) {
    if (x.root === null) continue
    const pre = x.root === '' ? '' : x.root + '/'
    x.nested = roots.filter((r) => r !== x.root && r.startsWith(pre) && (pre !== '' || r !== '')).map((r) => r.slice(pre.length))
  }
  return out
}

// ------------------------------------------------------------------------------------------------- pins (C.5)
// A pin file's lines: `immutableqc-head <ledgerId> <n>:<h> <time>`. Blank lines and lines starting with "#" are left
// out; any other line that does not read is returned as {line, text, error}.
function parsePinLines(input) {
  const lines = Array.isArray(input) ? input : String(input == null ? '' : input).split('\n')
  const out = []
  lines.forEach((raw, i) => {
    if (_isObj(raw)) { out.push({ line: i + 1, ...raw }); return }
    const t = String(raw).replace(/\r$/, '').trim()
    if (t === '' || t.startsWith('#')) return
    const m = /^immutableqc-head\s+([0-9a-f]{32})\s+(0|[1-9][0-9]*):([0-9a-f]{64})\s+(\S+)$/.exec(t)
    if (!m || !Number.isSafeInteger(Number(m[2])) || !isTime(m[4])) out.push({ line: i + 1, text: _clipText(t, 200), error: 'a pin line is written: immutableqc-head <ledger id, 32 hex> <record number>:<link, 64 hex> <time, YYYY-MM-DDTHH:mm:ss.sssZ>' })
    else out.push({ line: i + 1, ledgerId: m[1], n: Number(m[2]), h: m[3], at: m[4] })
  })
  return out
}

function formatPinLine(ledgerId, head, at) {
  if (!_HEX32.test(String(ledgerId)) || !head || !Number.isSafeInteger(head.n) || !isHex(head.h, 64) || !isTime(at)) throw new Error('A pin line needs the ledger id (32 hex), the head {n, h} and a time.')
  return `immutableqc-head ${ledgerId} ${head.n}:${head.h} ${at}`
}

const _clipText = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s)

// ---------------------------------------------------------------------------------------- multi-ledger audit (C)
const _ROLE_OF = { file: 'measured', 'file-removed': 'measured', reading: 'measured', step: 'agent', review: 'reviewer' }

// measured (file, file-removed, reading records), agent (step), reviewer (review), mixed (more than one), or by its
// sessions when it holds none of those (watch or scan: measured; MCP server: agent); empty when it holds nothing.
function _roleOf(v) {
  const roles = new Set()
  for (const [k, n] of Object.entries(v.kinds || {})) if (n && _ROLE_OF[k]) roles.add(_ROLE_OF[k])
  if (!roles.size) {
    if ((v.mcpSessions || []).length) roles.add('agent')
    else if ((v.sessions || []).length) roles.add('measured')
  }
  return roles.size === 0 ? 'empty' : roles.size === 1 ? [...roles][0] : 'mixed'
}

const _LINEAGE_CAP = 200, _TREE_NODES = 200, _TREE_BUDGET = 50000

// Several verified ledgers, each with its root (the folder holding its ImmutableQC folder; null for a ledger with no
// file root) and the files present under that root, audited together: each ledger as audit() does, then the lineage of
// every agent step (measured, derived or untraced inputs; outputs against the files), the reviews, the expectations
// and the pins, and one verdict. See the API notes at the top for the report.
function auditMany(entries, opts = {}) {
  const { expectHeads, expectKeyIds, allowChanges, pinLines, strict = false, where = 'command line', tool, ignore, folder } = opts
  const auditedAt = opts.auditedAt || new Date().toISOString()
  const maxDepth = Math.max(1, Math.min(256, Math.floor(Number(opts.maxDepth)) || 32))
  if (!Array.isArray(entries) || !entries.length) throw new Error('auditMany needs a list of at least one ledger: [{verified, root, files}].')
  _globMatcher(allowChanges, 'A pattern of files expected to change')
  const stationKeys = _keyList(opts.stationKeys, 'station'), reviewerKeys = _keyList(opts.reviewerKeys, 'reviewer')
  const many = entries.length > 1
  const Ls = entries.map((en, li) => {
    if (!_isObj(en) || !_isObj(en.verified) || !Array.isArray(en.verified.records) || !(en.verified.files instanceof Map)) throw new TypeError(`auditMany: entry ${li + 1} needs {verified}, from verifyLedger.`)
    const v = en.verified, H = _isObj(v.header) ? v.header : null
    const ledgerId = H && typeof H.ledgerId === 'string' && _HEX32.test(H.ledgerId) ? H.ledgerId : null
    const station = H && typeof H.station === 'string' ? H.station : null
    const root = typeof en.root === 'string' ? en.root : null
    const label = typeof en.label === 'string' && en.label ? en.label : root ? root : station || (ledgerId ? `ledger ${ledgerId.slice(0, 8)}` : `ledger ${li + 1}`)
    const nested = Array.isArray(en.nested) ? en.nested.filter((x) => typeof x === 'string' && x !== '').map((x) => x.replace(/\/+$/, '')) : []
    const folderOwn = en.folderOwn === true || en.root === ''
    const files = _fileMap(en.files == null ? null : en.files)
    return { li, v, H, ledgerId, station, root, label, nested, folderOwn, files, unpaired: en.unpaired === true && files === null, paired: en.paired === true && files !== null, ledgerPath: typeof en.ledgerPath === 'string' ? en.ledgerPath : null, good: v.records.slice(0, v.goodCount), steps: [], copyOf: null }
  })
  const pre = (L) => (many ? `${L.label}: ` : '')
  const recRef = (L, n) => ({ ledgerId: L.ledgerId, ledger: L.li, n })
  // every ledger with each id
  const idCopies = new Map()
  for (const L of Ls) if (L.ledgerId) { const a = idCopies.get(L.ledgerId); if (a) a.push(L); else idCopies.set(L.ledgerId, [L]) }
  // copies of the ledger alone (INT-9, N1; the rule at the top)
  const igAll = ignoreMatcher(ignore)
  // a folder holds a ledger's files: one it seals, or one of its steps' outputs, is present
  const outsOf = (L) => L.good.flatMap((o) => (o && o.kind === 'step' ? _listParse(o.f.outputs, _refParse, 1, 'file reference').list || [] : []))
  const holds = (L) => L.files !== null && ([...L.v.files.values()].some((e) => e.latest.kind === 'file' && L.files.has(e.path)) || outsOf(L).some((r) => L.files.has(r.path)))
  const bare = (L) => L.files === null || [...L.files.keys()].every((p) => isNeverDataPath(p) || igAll(p) || L.nested.some((x) => p === x || p.startsWith(x + '/')))
  const prefixOf = (A, B) => {
    if (!A.H || !B.H || A.H.g !== B.H.g || !A.v.headerOk || !B.v.headerOk || A.v.problems.length) return false
    const k = A.v.goodCount
    return k <= B.v.goodCount && (k === 0 || A.v.records[k - 1].h === B.v.records[k - 1].h)
  }
  for (const cs of idCopies.values()) {
    if (cs.length < 2) continue
    for (const L of cs) {
      if (L.folderOwn || !bare(L)) continue
      const O = cs.find((o) => o !== L && !o.copyOf && holds(o) && prefixOf(L, o))
      if (O) L.copyOf = O
    }
  }
  // byId: the ledger each id resolves to (reviews): the folder's own copy, else the longest one that is not a copy of
  // the ledger alone (an older backup that sorts first is not the one reviews resolve against: INT-9, N1)
  const byId = new Map(), dupes = []
  const firstRecs = (L) => (L.v.goodCount === 1 ? 'its first record' : `its first ${formatCount(L.v.goodCount)} records`)
  for (const [id, cs] of idCopies) {
    const own = cs.filter((L) => !L.copyOf)
    const main = own.find((L) => L.folderOwn) || own.reduce((a, L) => (!a || L.v.goodCount > a.v.goodCount ? L : a), null) || cs[0]
    byId.set(id, main)
    for (const L of cs) {
      if (L === main) continue
      const older = prefixOf(L, main) && L.v.goodCount < main.v.goodCount
      const full = prefixOf(L, main) ? (older ? ` and ${firstRecs(L)} of ${formatCount(main.v.goodCount)}, with its own folder: an older copy (a backup), or this copy was cut and the whole ledger kept at ${main.label}; check which one the station writes to` : ' and the same records, with its own folder: a copy of that ledger, audited as itself') : ': it is a copy of that ledger'
      dupes.push(`${L.label} has the same ledger id as ${(L.copyOf || main).label} (${id})${L.copyOf ? ` and ${L.v.goodCount === L.copyOf.v.goodCount ? 'the same records' : firstRecs(L)}, ${L.files === null ? 'with no folder' : 'in a folder with no data files'}: a copy of that ledger alone, checked through it` : `${full} (${main.label} is used to resolve reviews)`}`)
    }
  }
  const copiesOf = (id) => idCopies.get(id) || []

  // steps (from the records before each ledger's first problem; a copy's are the other's)
  const S = [], stepAt = new Map()
  for (const L of Ls) {
    if (L.copyOf) continue
    for (const o of L.good) {
      if (!o || o.kind !== 'step') continue
      const ins = _listParse(o.f.inputs, _refParse, 0, 'file reference'), outs = _listParse(o.f.outputs, _refParse, 1, 'file reference')
      if (ins.why || outs.why) continue
      const s = { i: S.length, L, n: o.n, h: o.h, f: o.f, inputs: ins.list, outputs: outs.list, ins: [], inP: [], outs: [], edges: [], revs: [] }
      S.push(s)
      L.steps.push(s)
      stepAt.set(`${L.li}:${o.n}`, s)
    }
  }

  // each ledger on its own, files against its own root (paths a step names are not "not sealed")
  for (const L of Ls) {
    const covered = new Set()
    for (const s of L.steps) { for (const r of s.outputs) covered.add(r.path); for (const r of s.inputs) covered.add(r.path) }
    L.report = _auditOne(L.v, L.files, { allowChanges, strict: false, auditedAt, where, tool, ignore }, { covered, nested: L.nested, copyOf: L.copyOf ? L.copyOf.label : null })
  }

  // lineage index: every sealed file version by SHA-256 (measured), every step output by SHA-256 (derived). File
  // records count as measurements only from a ledger signed by a listed station key, or, with no station keys listed,
  // from a ledger that holds no step records (an agent's own ledger never measures its own inputs); the others are
  // kept apart, to say why an input they hold is untraced.
  const countsAsMeasured = (L) => (stationKeys ? stationKeys.includes(L.v.keyId) : !(L.v.kinds && L.v.kinds.step))
  const measured = new Map(), uncounted = new Map()
  for (const L of Ls) {
    if (L.copyOf) continue // the same records as the ledger it copies
    if (!countsAsMeasured(L)) {
      for (const e of L.v.files.values()) for (const x of e.versions) if (x.kind === 'file') { const a = uncounted.get(x.sha256); if (a) { if (!a.includes(L)) a.push(L) } else uncounted.set(x.sha256, [L]) }
      continue
    }
    for (const e of L.v.files.values()) {
      const fv = e.versions.filter((x) => x.kind === 'file')
      let later = null
      for (let k = fv.length - 1; k >= 0; k--) {
        const x = fv[k], nx = fv[k + 1]
        if (nx && nx.sha256 !== x.sha256) later = nx
        const m = { L, path: e.path, n: x.n, sha256: x.sha256, bytes: x.bytes, observedAt: x.observedAt, event: x.event, later: later ? { n: later.n, observedAt: later.observedAt, event: later.event } : null }
        const a = measured.get(x.sha256)
        if (a) a.push(m)
        else measured.set(x.sha256, [m])
      }
    }
  }
  for (const a of measured.values()) if (a.length > 1) a.sort((x, y) => x.L.li - y.L.li || x.n - y.n)
  const producers = new Map()
  for (const s of S) {
    for (const r of s.outputs) {
      const a = producers.get(r.sha256)
      if (!a) producers.set(r.sha256, [s])
      else if (a[a.length - 1] !== s) a.push(s)
    }
  }
  const stepRef = (s) => ({ ledgerId: s.L.ledgerId, ledger: s.L.li, n: s.n })
  const mOut = (m) => ({ ledgerId: m.L.ledgerId, ledger: m.L.li, station: m.L.station, path: m.path, n: m.n, observedAt: m.observedAt, event: m.event, ...(m.later ? { sealedAgainN: m.later.n } : {}) })

  // each step's inputs: measured, derived (from which step) or untraced
  for (const s of S) {
    const at = s.f.at
    const edges = new Set()
    for (const r of s.inputs) {
      const inp = { path: r.path, sha256: r.sha256, bytes: r.bytes, state: 'untraced' }
      // the producer: the latest step before this one that wrote these bytes (in its own ledger, by record order;
      // across ledgers, by time, never one recorded later). A derived input is followed to its step even when a
      // station sealed the same bytes too (listed in measured), so the lineage is not lost.
      let p = null, later = null
      for (const c of producers.get(r.sha256) || []) {
        if (c === s) continue
        if (c.L === s.L ? c.n > s.n : c.f.at > at) { later = later || c; continue }
        if (!p || c.f.at > p.f.at || (c.f.at === p.f.at && c.L === p.L && c.n > p.n)) p = c
      }
      const ms = measured.get(r.sha256)
      if (ms) {
        inp.measured = ms.slice(0, 10).map(mOut)
        if (ms.length > 10) inp.measuredMore = ms.length - 10
      }
      if (p) { inp.state = 'derived'; inp.step = stepRef(p); edges.add(p.i) }
      else if (ms) {
        inp.state = 'measured'
        if (ms.every((m) => m.later)) {
          const m = ms[ms.length - 1]
          inp.changedAfter = { ledgerId: m.L.ledgerId, ledger: m.L.li, station: m.L.station, path: m.path, usedN: m.n, n: m.later.n, observedAt: m.later.observedAt, event: m.later.event, afterUse: m.later.observedAt > at }
        }
      } else {
        const un = uncounted.get(r.sha256)
        if (un) inp.why = stationKeys ? `sealed by key ${_joinList([...new Set(un.map((L) => L.v.keyId || 'unknown'))])}, not a listed station key` : `sealed only in ${_joinList(un.map((L) => L.label))}, a ledger that holds agent steps (an agent's own ledger never measures its inputs)`
        else if (later) inp.why = `written only by a step recorded after this one (record ${later.n} of ${later.L.label})`
      }
      s.ins.push(inp)
      s.inP.push(p)
    }
    s.edges = [...edges]
  }

  // each step's outputs against the files under its ledger's root (the latest step that wrote a path is the one compared)
  const writers = new Map()
  for (const s of S) {
    for (const r of s.outputs) {
      const key = `${s.L.li}\n${r.path}`
      const a = writers.get(key)
      if (a) a.push({ s, sha256: r.sha256 })
      else writers.set(key, [{ s, sha256: r.sha256 }])
    }
  }
  for (const s of S) {
    for (const r of s.outputs) {
      const ws = writers.get(`${s.L.li}\n${r.path}`), last = ws[ws.length - 1]
      const o = { path: r.path, sha256: r.sha256, bytes: r.bytes, state: 'match' }
      if (last.s !== s || last.sha256 !== r.sha256) { o.state = 'superseded'; o.supersededBy = stepRef(last.s) }
      else if (!s.L.files) o.state = 'not checked'
      else {
        const cur = s.L.files.has(r.path) ? s.L.files.get(r.path) : undefined
        if (cur === undefined) o.state = 'missing'
        else if (cur === null) o.state = 'not checked'
        else if (cur.sha256 !== r.sha256) {
          o.state = 'changed'
          o.present = { sha256: cur.sha256, bytes: cur.bytes }
          for (let k = ws.length - 2; k >= 0; k--) if (ws[k].sha256 === cur.sha256) { o.matchesStep = stepRef(ws[k].s); break }
        }
      }
      s.outs.push(o)
    }
  }

  // reviews: each subject resolved by ledger id, record number and link
  const reviews = []
  for (const L of Ls) {
    for (const o of L.good) {
      if (!o || o.kind !== 'review') continue
      const subs = _listParse(o.f.subjects, _subjParse, 1, 'record reference')
      if (subs.why) continue
      const rv = { ledgerId: L.ledgerId, ledger: L.li, keyId: L.v.keyId, n: o.n, h: o.h, station: o.f.station, reviewer: o.f.reviewer, decision: o.f.decision, note: o.f.note === '-' ? '' : o.f.note, at: o.f.at, subjects: [] }
      for (const sj of subs.list) {
        const T = byId.get(sj.ledgerId)
        const x = { ledgerId: sj.ledgerId, n: sj.n, h: sj.h, state: 'matches' }
        if (!T) x.state = 'unknown ledger'
        else {
          x.ledger = T.li
          const rec = sj.n <= T.v.goodCount ? T.v.records[sj.n - 1] : null
          if (!rec || rec.n !== sj.n || rec.h !== sj.h) {
            x.state = 'changed'
            x.why = rec ? 'its link is not the one reviewed' : sj.n > T.v.recordCount ? 'the ledger has no such record' : 'the record comes after the first problem in its ledger'
          } else {
            x.kind = rec.kind
            if (rec.kind === 'file' || rec.kind === 'file-removed') x.path = rec.f.path
            // the same record (ledger id, number and link) in every copy that holds it is the one reviewed
            if (rec.kind === 'step') for (const C of copiesOf(sj.ledgerId)) {
              const st = stepAt.get(`${C.li}:${sj.n}`)
              if (st && st.h === sj.h) st.revs.push(rv)
            }
          }
        }
        rv.subjects.push(x)
      }
      reviews.push(rv)
    }
  }
  // a reviewer is a signing key (the name is a label): each key's latest decision is the one with the highest record
  // number in its ledger (across several ledgers of one key, the latest by time). Rejected if any key's latest is
  // rejected, else question, else approved when a key's latest is approved (with reviewerKeys: a listed key), else
  // awaiting review.
  const approvedBy = new Map(), unlistedApprovals = []
  for (const s of S) {
    const byKey = new Map()
    for (const d of s.revs) {
      const k = d.keyId || `ledger ${d.ledger}`
      let m = byKey.get(k)
      if (!m) byKey.set(k, (m = new Map()))
      const p = m.get(d.ledger)
      if (!p || d.n > p.n) m.set(d.ledger, d)
    }
    const latest = new Set()
    let rej = false, que = false, app = false
    for (const m of byKey.values()) {
      let d = null
      for (const x of m.values()) if (!d || x.at > d.at) d = x
      latest.add(d)
      if (d.decision === 'rejected') rej = true
      else if (d.decision === 'question') que = true
      else if (d.decision === 'approved') {
        if (!reviewerKeys || reviewerKeys.includes(d.keyId)) { app = true; if (!approvedBy.has(d.keyId)) approvedBy.set(d.keyId, d.reviewer) }
        else unlistedApprovals.push({ s, d })
      }
    }
    s.reviewState = rej ? 'rejected' : que ? 'question' : app ? 'approved' : 'awaiting review'
    s.decisions = s.revs.map((d) => ({ reviewer: d.reviewer, keyId: d.keyId, decision: d.decision, note: d.note, at: d.at, ledgerId: d.ledgerId, ledger: d.ledger, n: d.n, latest: latest.has(d) }))
  }
  // per key, the approved steps whose latest decision from it is an approval that counts (the pass sentence, N5)
  const signOffs = new Map()
  for (const s of S) {
    if (s.reviewState !== 'approved') continue
    for (const d of s.decisions) {
      if (!d.latest || d.decision !== 'approved' || (reviewerKeys && !reviewerKeys.includes(d.keyId))) continue
      const k = d.keyId || 'unknown'
      let g = signOffs.get(k)
      if (!g) signOffs.set(k, (g = { keyId: k, reviewer: d.reviewer, steps: new Set() }))
      g.steps.add(s)
    }
  }

  // lineage summaries: strongly connected components of the step graph (iterative Tarjan), successors first, so each
  // step's summary is built from those of the steps it read from once (linear in steps and edges)
  const summ = _lineageSummaries(S)
  const sentenceOf = (x) => {
    if (x.cycle) return 'part of a cycle of steps: it does not trace back to measurements'
    if (x.untraced) return `traces to ${_plural(x.measured, 'measured file', 'measured files')}${x.over ? ' or more' : ''}, and ${_plural(x.untraced, 'input', 'inputs')} nothing measured`
    if (x.empty && !x.measured) return 'the step that wrote it recorded no inputs'
    if (x.empty) return `traces to ${_plural(x.measured, 'measured file', 'measured files')}${x.over ? ' or more' : ''}; a step on the way recorded no inputs`
    return `traces to ${_plural(x.measured, 'measured file', 'measured files')}${x.over ? ' or more' : ''}`
  }
  const lin = (s) => {
    const x = summ[s.i]
    const o = { measured: x.m.size, untraced: x.u.size, over: x.over, cycle: x.cycle, empty: x.empty }
    o.tracesToMeasured = !o.cycle && !o.untraced && !o.empty && o.measured > 0
    o.sentence = sentenceOf(o)
    return o
  }

  // trees: per output, depth-bounded and cycle-safe, at most _TREE_NODES nodes each and _TREE_BUDGET in all
  let budget = _TREE_BUDGET
  const treeOf = (s, out) => {
    let nodes = 0
    const seen = new Set(), onPath = new Set()
    const expand = (st, depth) => {
      onPath.add(st)
      seen.add(st)
      const inputs = []
      for (let k = 0; k < st.ins.length; k++) {
        if (nodes >= _TREE_NODES || budget <= 0) { inputs.push({ stop: 'size', more: st.ins.length - k }); break }
        nodes++
        budget--
        const inp = st.ins[k]
        const node = { path: inp.path, sha256: inp.sha256, bytes: inp.bytes, state: inp.state }
        if (inp.state === 'measured') node.measured = inp.measured[0]
        else if (inp.state === 'derived') {
          const p = st.inP[k]
          node.step = stepRef(p)
          if (onPath.has(p)) node.stop = 'cycle'
          else if (seen.has(p)) node.stop = 'shown above'
          else if (depth + 1 >= maxDepth) node.stop = 'depth'
          else node.inputs = expand(p, depth + 1)
        }
        inputs.push(node)
      }
      onPath.delete(st)
      return inputs
    }
    return { path: out.path, sha256: out.sha256, bytes: out.bytes, state: 'derived', step: stepRef(s), inputs: expand(s, 0) }
  }

  // the report's steps and lineage
  const steps = [], lineage = { maxDepth, outputs: [] }
  for (const s of S) {
    const l = lin(s)
    steps.push({
      ledgerId: s.L.ledgerId, ledger: s.L.li, label: s.L.label, n: s.n, h: s.h,
      station: s.f.station, actor: s.f.actor, tool: s.f.tool, action: s.f.action, at: s.f.at,
      inputs: s.ins, outputs: s.outs, review: { state: s.reviewState, decisions: s.decisions }, lineage: l,
    })
    for (const o of s.outs) {
      const tree = budget > 0 ? treeOf(s, o) : null
      lineage.outputs.push({ ledgerId: s.L.ledgerId, ledger: s.L.li, n: s.n, path: o.path, sha256: o.sha256, state: o.state, ...l, tree, ...(tree ? {} : { treeOmitted: true }) })
    }
  }

  // ------------------------------------------------------------------------ problems, for review, notes, verdict
  const problems = [], forReview = [], notes = []
  const groups = new Map()
  const add = (list, code, message, item, records) => {
    let g = groups.get(list === forReview ? 'r:' + code : 'n:' + code)
    if (!g) { g = { code, message, count: 0, items: [], records: [] }; groups.set(list === forReview ? 'r:' + code : 'n:' + code, g); list.push(g) }
    g.count++
    g.items.push(item)
    for (const r of records || []) g.records.push(r)
  }
  const ledgerRows = []
  for (const L of Ls) {
    const R = L.report
    const { method: _m, rerun: _r, ...rest } = R
    for (const p of R.problems) problems.push({ ...p, ledgerId: L.ledgerId, ledger: L.li, message: pre(L) + p.message, records: p.n ? [recRef(L, p.n)] : [] })
    for (const g of R.forReview) for (let k = 0; k < g.items.length; k++) add(forReview, g.code, null, pre(L) + g.items[k], [])
    for (const g of R.forReview) { const G = groups.get('r:' + g.code); for (const r of g.records) G.records.push({ ...r, ledger: L.li }) }
    for (const n of R.notes) for (const x of n.items) add(notes, n.code, null, pre(L) + x)
    ledgerRows.push({
      ledger: L.li, label: L.label, root: L.root, ledgerPath: L.ledgerPath, ledgerId: L.ledgerId, station: L.station, keyId: L.v.keyId,
      role: R.ledger.role, records: L.v.recordCount, goodRecords: L.v.goodCount, head: L.v.head, intact: R.ledger.intact,
      createdAt: R.ledger.createdAt, kinds: L.v.kinds, steps: L.steps.length, filesChecked: R.filesChecked, verdict: R.verdict, summary: R.summary,
      report: rest,
    })
  }
  // the group messages, now that the counts across ledgers are known
  const fileGroupMessage = {
    'sealed-more-than-once': (k) => `${_plural(k, 'file was', 'files were')} changed after ${k === 1 ? 'it was' : 'they were'} first sealed (each change is recorded).`,
    removed: (k) => `${_plural(k, 'file was', 'files were')} removed (each removal is recorded).`,
    'not-checked': (k) => `${_plural(k, 'sealed file is', 'sealed files are')} present but could not be checked (unreadable, or another name in a different Unicode form maps to ${k === 1 ? 'it' : 'them'}).`,
  }
  for (const g of forReview) g.message = fileGroupMessage[g.code](g.count)
  const noteMessages = new Map()
  for (const L of Ls) for (const n of L.report.notes) if (!noteMessages.has(n.code)) noteMessages.set(n.code, n)
  for (const g of notes) {
    const one = noteMessages.get(g.code)
    g.message = many ? _manyNoteMessage(g.code, g.count, one.message) : one.message
  }

  const stepName = (s) => `${pre(s.L)}record ${s.n} (${s.f.actor}: ${_clip(s.f.action, 60)})`
  let outChanged = 0, outMissing = 0, outNotChecked = 0
  // a ledger with no folder to check against: its sealed files (and its steps' outputs) were not checked; unpaired: a
  // problem, never a wrong root
  let ledgersNotPaired = 0
  for (const L of Ls) {
    if (L.files) continue
    const live = L.report.files.filter((f) => f.state === 'not checked').length
    const outs = new Set()
    for (const s of L.steps) for (const o of s.outs) if (o.state !== 'superseded') outs.add(o.path)
    const k = live + outs.size
    if (k && L.unpaired) {
      ledgersNotPaired++
      problems.push({ code: 'ledger-not-paired', ledgerId: L.ledgerId, ledger: L.li, message: `${L.label} seals ${_plural(k, 'file', 'files')}, none of them in the audited folder at its sealed path and size, so no folder was checked against it: it was renamed or moved from the folder it seals, or its files were removed or changed. Audit that folder with it: iqc audit <folder> --ledger ${_shellArg(L.ledgerPath || L.label) || '<file>'}.`, records: [] })
    } else if (k) add(forReview, 'files-not-checked', null, `${L.label} seals ${_plural(k, 'file', 'files')}, but no folder was checked against it`, [])
  }
  // N2: a paired ledger that may be checked against the wrong folder (_pairedFolder): for review, never a pass
  for (const L of Ls) {
    const pf = L.paired ? _pairedFolder(L.v, L.files, igAll, L.nested) : null
    if (pf) add(forReview, 'paired-folder-unsure', null, pre(L) + _pairedItem(pf, L.ledgerPath, L.ledgerPath || (L.ledgerId ? `ledger ${L.ledgerId}` : L.label)), [])
  }
  for (const s of S) {
    for (const o of s.outs) {
      if (o.state === 'changed') {
        outChanged++
        problems.push({ code: 'output-changed', ledgerId: s.L.ledgerId, ledger: s.L.li, n: s.n, path: o.path, message: `${pre(s.L)}${o.path} changed since the agent step in record ${s.n} wrote it${o.matchesStep ? `; it matches the version written in record ${o.matchesStep.n}` : ''}.`, records: [recRef(s.L, s.n)] })
      } else if (o.state === 'missing') {
        outMissing++
        problems.push({ code: 'output-missing', ledgerId: s.L.ledgerId, ledger: s.L.li, n: s.n, path: o.path, message: `${pre(s.L)}${o.path} is missing: the agent step in record ${s.n} wrote it, and no removal is recorded.`, records: [recRef(s.L, s.n)] })
      } else if (o.state === 'not checked') {
        outNotChecked++
        if (s.L.files) add(forReview, 'outputs-not-checked', null, `${pre(s.L)}${o.path}: written by the agent step in record ${s.n}, present but it could not be read`, [recRef(s.L, s.n)])
      }
    }
    const untraced = s.ins.filter((x) => x.state === 'untraced')
    if (untraced.length) add(forReview, 'untraced-input', null, `${stepName(s)}: ${untraced.slice(0, 5).map((x) => `${x.path} (${x.sha256.slice(0, 12)}…${x.why ? `; ${x.why}` : ''})`).join(', ')}${untraced.length > 5 ? ` and ${untraced.length - 5} more` : ''} ${untraced.length === 1 ? 'matches' : 'match'} no sealed measurement and no recorded step output`, [recRef(s.L, s.n)])
    if (!s.inputs.length && s.reviewState !== 'approved') add(forReview, 'no-inputs', null, `${pre(s.L)}Step ${s.n} (${_clip(s.f.action, 60)}) names no inputs: its outputs trace to nothing measured`, [recRef(s.L, s.n)])
    const resealed = s.ins.filter((x) => x.changedAfter)
    if (resealed.length) {
      add(forReview, 'input-changed-after-use', null, `${stepName(s)}: ${resealed.slice(0, 5).map((x) => { const c = x.changedAfter; return c.afterUse ? `${x.path}: the file changed after this step used it (${c.path} sealed again in record ${c.n} of ${Ls[c.ledger].label}, ${_when(c.observedAt)})` : `${x.path}: the step used an earlier version (${c.path} had been sealed again in record ${c.n} of ${Ls[c.ledger].label}, ${_when(c.observedAt)}, before the step)` }).join('; ')}`,
        [recRef(s.L, s.n), ...resealed.map((x) => ({ ledgerId: x.changedAfter.ledgerId, ledger: x.changedAfter.ledger, n: x.changedAfter.n }))])
    }
  }
  // a step in a cycle of steps (its inputs are, through other steps, its own outputs) traces to no measurement for
  // that input, though no input is untraced: it goes to review too
  for (const s of S) if (summ[s.i].ownCycle) add(forReview, 'step-cycle', null, `${stepName(s)}: its inputs come, through other recorded steps, from its own outputs`, [recRef(s.L, s.n)])
  for (const s of S) {
    if (s.reviewState === 'rejected' || s.reviewState === 'question') {
      const ds = s.decisions.filter((d) => d.latest && d.decision === s.reviewState)
      add(forReview, s.reviewState === 'rejected' ? 'review-rejected' : 'review-question', null, `${stepName(s)}: ${ds.map((d) => `${d.decision} by ${d.reviewer} (key ${d.keyId || 'unknown'}), ${_when(d.at)}${d.note ? ` ("${_clipText(d.note, 120)}")` : ''}`).join('; ')}`,
        [recRef(s.L, s.n), ...ds.map((d) => ({ ledgerId: d.ledgerId, ledger: d.ledger, n: d.n }))])
    }
  }
  const awaiting = S.filter((s) => s.reviewState === 'awaiting review')
  for (const s of awaiting) add(notes, 'awaiting-review', null, stepName(s))
  let reviewMismatch = 0
  for (const rv of reviews) {
    const RL = Ls[rv.ledger]
    for (const x of rv.subjects) {
      if (x.state === 'changed') {
        reviewMismatch++
        problems.push({ code: 'review-subject-changed', ledgerId: rv.ledgerId, ledger: rv.ledger, n: rv.n, message: `${pre(RL)}the review in record ${rv.n} (${rv.decision} by ${rv.reviewer}) names record ${x.n} of ${Ls[x.ledger].label}, which no longer matches: ${x.why}, so the record changed after it was reviewed.`, records: [recRef(RL, rv.n), { ledgerId: x.ledgerId, ledger: x.ledger, n: x.n }] })
      } else if (x.state === 'unknown ledger') add(notes, 'review-unknown-ledger', null, `${pre(RL)}record ${rv.n} (${rv.decision} by ${rv.reviewer}) names record ${x.n} of ledger ${x.ledgerId}, which was not audited`)
    }
  }

  // expectations: heads, key ids, pins
  const expectations = { heads: [], keyIds: [], pins: [] }
  // several copies of a pinned ledger id (N1): a copy that lacks the pinned record, is not the audited folder's own,
  // and holds the first records of another copy that holds the pin and its files, is an older copy, not a cut. Every
  // other miss fails: the folder's own copy cut, or a cut copy beside an uncut ledger alone (MISSED-2).
  const settle = (rs, exp, what) => {
    for (const x of rs) {
      if (x.ok || x.T.folderOwn || !(exp.n > x.T.v.recordCount)) continue
      const o = rs.find((y) => y !== x && y.ok && !y.older && holds(y.T) && prefixOf(x.T, y.T))
      if (o) Object.assign(x, { ok: true, older: o.T, message: `The ${what} is record ${exp.n}; this copy holds ${firstRecs(x.T).replace(/^its /, 'the ')} of ${o.T.label}, which holds the ${what}: an older copy, not a cut.` })
    }
    return rs
  }
  const pinnedLs = new Set()
  const listOf = (x) => (x == null || x === '' ? [] : Array.isArray(x) ? x : typeof x === 'string' ? x.split(/[\n,]/).map((t) => t.trim()).filter(Boolean) : _isObj(x) && !_own(x, 'n') ? Object.entries(x).map(([id, hd]) => ({ ledgerId: id, ...parseHead(hd) })) : [x])
  for (const raw of listOf(expectHeads)) {
    let exp = null, ok = false, message, target = null
    try {
      if (_isObj(raw)) exp = { ledgerId: raw.ledgerId || null, ...parseHead({ n: raw.n, h: raw.h }) }
      else {
        const m = /^\s*(?:([0-9a-f]{32})[\s:]+)?(.+)$/.exec(String(raw))
        exp = { ledgerId: m && m[1] ? m[1] : null, ...parseHead(m ? m[2] : String(raw)) }
      }
    } catch (e) { message = `The pinned head ${_clip(String(raw), 90)} could not be read: ${e.message}` }
    if (exp) {
      // which ledgers the head binds to: the named ledger id (every copy), the only ledger, or the folder's own ledger
      let Ts = null
      if (exp.ledgerId) {
        Ts = copiesOf(exp.ledgerId)
        if (!Ts.length) message = `The pinned head names ledger ${exp.ledgerId}, which was not audited. ${_GONE_TEXT}`
      } else if (Ls.length === 1) Ts = [Ls[0]]
      else {
        const own = Ls.find((L) => L.folderOwn)
        if (own) Ts = own.ledgerId ? copiesOf(own.ledgerId) : [own]
        else message = `The pinned head ${formatHead(exp)} names no ledger id, and ${formatCount(Ls.length)} ledgers were audited with none of them the folder's own: name the ledger id (<ledger id>:${exp.n}:${exp.h}, as iqc head prints it).`
      }
      if (Ts && Ts.length) {
        for (const T of Ts) pinnedLs.add(T)
        Ts = Ts.filter((T) => !T.copyOf) // a copy of the ledger alone: checked through the ledger it copies
        const rs = settle(Ts.map((T) => ({ T, ..._copyCheck(T, exp, Ts.length > 1, 'pinned head') })), exp, 'pinned head')
        target = Ts[0]
        ok = rs.every((x) => x.ok)
        message = rs.map((x) => `${many ? `${x.T.label}: ` : ''}${x.message}`).join(' ')
        for (const x of rs) if (!x.ok) problems.push({ code: 'expect-head', ledgerId: x.T.ledgerId, message: `${many ? `${x.T.label}: ` : ''}${x.message}`, records: [recRef(x.T, exp.n)] })
      }
    }
    expectations.heads.push({ expected: exp ? `${exp.ledgerId ? exp.ledgerId + ' ' : ''}${formatHead(exp)}` : String(raw), ledgerId: target ? target.ledgerId : exp ? exp.ledgerId : null, ok, message })
    if (!ok && !(exp && target)) problems.push({ code: 'expect-head', ledgerId: null, message, records: [] })
  }
  const keyList = listOf(expectKeyIds).map((k) => String(k).trim().toLowerCase())
  for (const want of keyList) {
    const hit = Ls.filter((L) => L.v.keyId === want)
    const ok = hit.length > 0
    const message = ok ? `${hit.map((L) => L.label).join(', ')} ${hit.length === 1 ? 'is' : 'are'} signed with the expected key ${want}.` : `No audited ledger is signed with the expected key ${want}: a ledger was signed with another key, or its ledger was not included.`
    expectations.keyIds.push({ expected: want, ok, message })
    if (!ok) problems.push({ code: 'expect-key', message, records: [] })
  }
  const keysFound = () => _joinList([...new Map(Ls.map((L) => [L.v.keyId || 'unknown', `${L.v.keyId || 'unknown'} (${L.station || L.label})`])).values()])
  let unexpectedKeys = 0
  if (keyList.length) {
    for (const L of Ls) {
      if (keyList.includes(L.v.keyId)) continue
      if (!many) { add(notes, 'unexpected-key', null, `${L.label}: key id ${L.v.keyId || 'unknown'}`); continue }
      unexpectedKeys++
      problems.push({ code: 'unexpected-key', ledgerId: L.ledgerId, ledger: L.li, message: `${L.label} is signed with key ${L.v.keyId || 'unknown'}, which is not among the expected keys. The keys found: ${keysFound()}. Give each key the lab trusts with --expect-key (the instrument's, the agent's and each reviewer's).`, records: [] })
    }
  }
  // station keys: each must sign an audited ledger (as an expected key)
  for (const want of stationKeys || []) {
    if (Ls.some((L) => L.v.keyId === want)) continue
    problems.push({ code: 'station-key-not-found', message: `No audited ledger is signed with the station key ${want}: the key is not that station's, or the station's ledger was not included. ${_GONE_TEXT} The keys found: ${keysFound()}.`, records: [] })
  }
  let pinFails = 0, pinsMissing = 0
  const pins = parsePinLines(pinLines == null ? [] : pinLines)
  // a pin file with no pin line checks nothing: it fails
  if (pinLines != null && !pins.length) problems.push({ code: 'pin-file-empty', message: 'The pin file holds no pin lines (it is empty, or holds only blank lines and lines starting with #), so no head was checked against it. Give the file that watch or seal --pin-file wrote.', records: [] })
  // one problem per ledger id that pins name and no audited ledger has
  const missingPins = new Map()
  for (const pn of pins) {
    if (pn.error) {
      pinFails++
      const message = `Pin line ${pn.line} could not be read (${pn.error}): ${_clip(pn.text || '', 80)}.`
      expectations.pins.push({ line: pn.line, ok: false, message })
      problems.push({ code: 'pin-unreadable', message, records: [] })
      continue
    }
    const all = copiesOf(pn.ledgerId)
    if (!all.length) {
      pinsMissing++
      let m = missingPins.get(pn.ledgerId)
      if (!m) { m = { lines: [], last: pn, problem: { code: 'pin-ledger-missing', ledgerId: pn.ledgerId, message: '', records: [] } }; missingPins.set(pn.ledgerId, m); problems.push(m.problem) }
      m.lines.push(pn.line)
      if (pn.n >= m.last.n) m.last = pn
      expectations.pins.push({ line: pn.line, ledgerId: pn.ledgerId, n: pn.n, h: pn.h, at: pn.at, ok: false, message: m.problem })
      continue
    }
    for (const T of all) pinnedLs.add(T)
    const Ts = all.filter((T) => !T.copyOf) // a copy of the ledger alone: checked through the ledger it copies
    const rs = settle(Ts.map((T) => ({ T, ..._copyCheck(T, { n: pn.n, h: pn.h }, Ts.length > 1, 'pinned head') })), pn, 'pin')
    const ok = rs.every((x) => x.ok)
    const message = rs.map((x) => `${many ? `${x.T.label}: ` : ''}pin line ${pn.line} (${_when(pn.at)}): ${x.message}`).join(' ')
    expectations.pins.push({ line: pn.line, ledgerId: pn.ledgerId, ledger: Ts[0].li, n: pn.n, h: pn.h, at: pn.at, ok, message })
    if (!ok) pinFails++
    for (const x of rs) if (!x.ok) problems.push({ code: 'pin', ledgerId: pn.ledgerId, ledger: x.T.li, message: `${many ? `${x.T.label}: ` : ''}pin line ${pn.line} (${_when(pn.at)}): ${x.message}`, records: [recRef(x.T, pn.n)] })
  }
  for (const [id, m] of missingPins) {
    m.problem.message = `The pin file names ledger ${id} (${_plural(m.lines.length, 'pin line', 'pin lines')}; the latest pins record ${m.last.n}, ${_when(m.last.at)}), and no audited ledger has that id. ${_GONE_TEXT}`
  }
  for (const x of expectations.pins) if (_isObj(x.message)) x.message = x.message.message
  // HON-1: pins and pinned heads that hold for some ledger do not cover the folder's own ledger when none names it (a
  // ledger started over beside a planted copy of the pinned one). When none holds, each one failed above already.
  let ledgersNotPinned = 0
  if (pinnedLs.size) for (const L of Ls) {
    if (!L.folderOwn || pinnedLs.has(L)) continue
    ledgersNotPinned++
    problems.push({ code: 'ledger-not-pinned', ledgerId: L.ledgerId, ledger: L.li, message: `${L.label} is this folder's own ledger (ledger ${L.ledgerId || 'unknown'}), and no pin line or pinned head names it, while they name ${_joinList([...new Set([...pinnedLs].map((T) => T.label))])}: the folder's ledger was started over or replaced after it was pinned (a copy of a pinned ledger elsewhere in the folder does not stand in for it), or it was never pinned. If it is new, add its head as iqc head prints it.`, records: [] })
  }
  if (dupes.length) for (const d of dupes) add(forReview, 'duplicate-ledger', null, d, [])

  // what counted, said when it was not narrowed by the caller: measured inputs, approvals, and the ledgers no pinned
  // head covers (records cut from their end cannot show)
  // decision 1 (2026-11-27): with no station keys listed, measured inputs are for review, one item per key counted
  const measuredKeys = new Map()
  for (const s of S) for (const x of s.ins) if (x.state === 'measured') for (const m of x.measured) {
    const k = Ls[m.ledger].v.keyId || 'unknown'
    let e = measuredKeys.get(k)
    if (!e) measuredKeys.set(k, (e = { station: Ls[m.ledger].station || Ls[m.ledger].label, steps: new Set() }))
    e.steps.add(s)
  }
  if (!stationKeys && measuredKeys.size) for (const [k, e] of measuredKeys) add(forReview, 'station-keys-not-listed', null, `${k} (${e.station}): counted as measuring the inputs of ${_plural(e.steps.size, 'agent step', 'agent steps')}`, [...e.steps].map((s) => recRef(s.L, s.n)))
  if (!reviewerKeys && approvedBy.size) for (const [k, who] of approvedBy) add(notes, 'reviewer-keys-not-listed', null, `${k || 'unknown'} (${who})`)
  for (const { s, d } of unlistedApprovals) add(notes, 'review-unlisted-key', null, `${stepName(s)}: approved by ${d.reviewer} (key ${d.keyId || 'unknown'}), not a listed reviewer key`, [{ ledgerId: d.ledgerId, ledger: d.ledger, n: d.n }])
  for (const L of Ls) if (!pinnedLs.has(L)) add(notes, 'no-pinned-head', null, `${pre(L)}${L.v.head ? `the head now is ${formatHead(L.v.head)}` : 'the ledger has no readable head'}`)

  const NOTE_TEXT = {
    'awaiting-review': (k) => `${_plural(k, 'agent step is', 'agent steps are')} awaiting review (no reviewer has signed off on ${k === 1 ? 'it' : 'them'}).`,
    'review-unknown-ledger': (k) => `${_plural(k, 'review names a record', 'reviews name records')} in a ledger that was not audited.`,
    'unexpected-key': (k) => `${_plural(k, 'ledger is', 'ledgers are')} signed with a key that is not among the expected ones.`,
    'reviewer-keys-not-listed': () => `Approvals count from any key that signed a review here (keys: ${_joinList([...approvedBy].map(([k, who]) => `${k || 'unknown'} (${who})`))}). List reviewer keys with --reviewer-key to count only theirs.`,
    'review-unlisted-key': (k) => `${_plural(k, 'approval is', 'approvals are')} signed with a key that is not a listed reviewer key, so ${k === 1 ? 'it does' : 'they do'} not count.`,
    'no-pinned-head': () => _NO_PIN_TEXT,
  }
  const REVIEW_TEXT = {
    'untraced-input': (k) => `${_plural(k, 'agent step', 'agent steps')} used inputs nothing measured: they match no sealed measurement and no recorded step output in the ledgers audited.`,
    'input-changed-after-use': (k) => `${_plural(k, 'agent step', 'agent steps')} used a file that was sealed again later (the file changed after the step used it, or the step used an earlier version).`,
    'step-cycle': (k) => `${_plural(k, 'agent step is', 'agent steps are')} part of a cycle of steps: ${k === 1 ? 'its' : 'their'} inputs are, through other recorded steps, ${k === 1 ? 'its' : 'their'} own outputs, so they do not trace back to measurements.`,
    'review-rejected': (k) => `${_plural(k, 'agent step was', 'agent steps were')} rejected by a reviewer.`,
    'review-question': (k) => `${_plural(k, 'agent step was', 'agent steps were')} questioned by a reviewer.`,
    'files-not-checked': (k) => (k === 1 ? 'A ledger seals files, but no folder was checked against it.' : `${formatCount(k)} ledgers seal files, but no folder was checked against them.`),
    'outputs-not-checked': (k) => `${_plural(k, 'agent output is', 'agent outputs are')} present but could not be read, so ${k === 1 ? 'it was' : 'they were'} not checked.`,
    'no-inputs': (k) => `${_plural(k, 'agent step names', 'agent steps name')} no inputs: ${k === 1 ? 'its' : 'their'} outputs trace to nothing measured (a reviewer's approval clears this).`,
    'paired-folder-unsure': _PAIRED_TEXT,
    'duplicate-ledger': (k) => `${_plural(k, 'ledger has', 'ledgers have')} the same ledger id as another one audited: a copy of the same ledger (each pin and pinned head is checked against every copy but a copy of the ledger alone, and an older copy is not a cut when another copy holds the pin and its files).`,
    'station-keys-not-listed': () => `Inputs count as measured because a ledger here sealed them, and no station keys were listed (keys counted: ${_joinList([...measuredKeys].map(([k, e]) => `${k} (${e.station})`))}), so any key counts, even one an agent made to seal an input it invented. A reviewer's approval does not clear this: audit again with --station-key <key id> for each instrument (in the app, Station keys).`,
  }
  for (const g of notes) if (NOTE_TEXT[g.code]) g.message = NOTE_TEXT[g.code](g.count)
  for (const g of forReview) if (REVIEW_TEXT[g.code]) g.message = REVIEW_TEXT[g.code](g.count)
  const ORDER = ['files-not-checked', 'paired-folder-unsure', 'not-checked', 'outputs-not-checked', 'duplicate-ledger', 'sealed-more-than-once', 'removed', 'station-keys-not-listed', 'untraced-input', 'no-inputs', 'step-cycle', 'input-changed-after-use', 'review-rejected', 'review-question']
  forReview.sort((a, b) => ORDER.indexOf(a.code) - ORDER.indexOf(b.code))

  // counts and verdict
  const sum = (k) => Ls.reduce((a, L) => a + (L.report.counts[k] || 0), 0)
  const inputs = S.reduce((a, s) => a + s.ins.length, 0)
  const counts = {
    ledgers: Ls.length, records: sum('records'), goodRecords: sum('goodRecords'),
    sealed: sum('sealed'), match: sum('match'), changed: sum('changed'), missing: sum('missing'), removed: sum('removed'), backAfterRemoval: sum('backAfterRemoval'), notSealed: sum('notSealed'), notChecked: sum('notChecked'),
    steps: S.length, inputs, measuredInputs: S.reduce((a, s) => a + s.ins.filter((x) => x.state === 'measured').length, 0), derivedInputs: S.reduce((a, s) => a + s.ins.filter((x) => x.state === 'derived').length, 0), untracedInputs: S.reduce((a, s) => a + s.ins.filter((x) => x.state === 'untraced').length, 0),
    outputs: S.reduce((a, s) => a + s.outs.length, 0), outputsChanged: outChanged, outputsMissing: outMissing, outputsNotChecked: outNotChecked,
    reviews: reviews.length, stepsApproved: S.filter((s) => s.reviewState === 'approved').length, stepsQuestion: S.filter((s) => s.reviewState === 'question').length, stepsRejected: S.filter((s) => s.reviewState === 'rejected').length, stepsAwaiting: awaiting.length,
    problems: problems.length, ledgerProblems: sum('ledgerProblems'), review: forReview.length, reviewItems: forReview.reduce((a, g) => a + g.count, 0), notes: notes.length, filesRead: sum('filesRead'), bytesRead: sum('bytesRead'),
    pinsChecked: expectations.pins.length, pinFails, pinsMissing, pinLedgersMissing: missingPins.size, pinFileEmpty: problems.some((p) => p.code === 'pin-file-empty') ? 1 : 0, ledgersNotPinned, ledgersNotPaired, unexpectedKeys, reviewMismatch,
  }
  const verdict = problems.length || (strict && (forReview.length || notes.length)) ? 'fail' : forReview.length ? 'review' : 'pass'
  const report = {
    format: AUDIT_FORMAT, version: 1, kind: 'many', verdict, summary: '', strict: !!strict,
    filesChecked: Ls.some((L) => L.files !== null),
    counts, problems, forReview, notes,
    allowChanges: { patterns: allowChanges == null ? [] : Array.isArray(allowChanges) ? allowChanges.slice() : [allowChanges], matched: Ls.flatMap((L) => L.report.allowChanges.matched.map((x) => pre(L) + x)) },
    ledgers: ledgerRows, steps, reviews, lineage, expectations,
    files: Ls.flatMap((L) => L.report.files.map((f) => ({ ...f, ledger: L.li, ledgerId: L.ledgerId }))),
    method: {
      recomputed: [
        'each ledger: its header (key id, genesis fingerprint, signature) and every record (fingerprint, link and signature: ECDSA P-256 with SHA-256, low-S only)',
        `the SHA-256 of every file present under each ledger's folder (${_plural(counts.filesRead, 'file', 'files')}, ${formatBytes(counts.bytesRead)})`,
        "every agent step's inputs, traced: each input's SHA-256 against every sealed measurement and every recorded step output",
        "every review's records, by ledger id, record number and link",
      ],
      format: `${FORMAT} version ${FORMAT_VERSION}`, tool: tool || `immutableqc-core/${VERSION}`, core: VERSION, auditedAt,
      where: where === 'browser' ? 'in a browser' : 'on the command line',
    },
    rerun: [],
  }
  report.summary = _summaryMany(report, Ls, signOffs)
  report.rerun = [
    'In a browser: open immutableqc.com/app/ and drop the lab folder (every ledger in it is found). Every file is read in the browser; nothing is uploaded.',
    _commandLine(folder, '<lab folder>', `${(stationKeys || []).map((k) => ` --station-key ${k}`).join('')}${(reviewerKeys || []).map((k) => ` --reviewer-key ${k}`).join('')}`, report.allowChanges.patterns),
    ...Ls.filter((L) => L.ledgerId && L.v.head && L.v.head.n > 0).map((L) => `Pin ${L.label}'s head somewhere else: ${formatPinLine(L.ledgerId, L.v.head, auditedAt)}`),
  ]
  return report
}

// A list of key ids (16 hex) for stationKeys and reviewerKeys: null when none is given.
function _keyList(x, what) {
  const list = x == null || x === '' ? [] : Array.isArray(x) ? x : String(x).split(/[\s,]+/)
  const out = []
  for (const k of list) {
    const t = String(k).trim().toLowerCase()
    if (t === '') continue
    if (!_HEX16.test(t)) throw new Error(`A ${what} key is a key id, 16 hex characters (iqc head and iqc status print it), not ${_clip(String(k))}.`)
    if (!out.includes(t)) out.push(t)
  }
  return out.length ? out : null
}

// _headCheck against one of several copies of a ledger id: a copy shorter than the head was cut, or is an older copy.
function _copyCheck(T, exp, several, what) {
  const r = _headCheck(T.v, exp, what)
  if (!r.ok && several && T.v.header && exp.n > T.v.recordCount) return { ok: false, message: `The ${what} is record ${exp.n}, but this copy of the ledger has only ${_plural(T.v.recordCount, 'record', 'records')}: it was cut, or it is an older copy.` }
  return r
}

function _manyNoteMessage(code, k, one) {
  const T = {
    unwatched: () => `${_plural(k, 'change was', 'changes were')} found by a later scan: ${k === 1 ? 'it' : 'they'} happened while nothing was watching, so ${k === 1 ? 'its' : 'their'} time is unknown.`,
    'not-sealed': () => `${_plural(k, 'file is', 'files are')} present but never sealed.`,
    'back-after-removal': () => `${_plural(k, 'file is', 'files are')} present again after ${k === 1 ? 'its' : 'their'} removal was recorded, and not sealed since.`,
    'excluded-after-seal': () => `${_plural(k, 'sealed file is', 'sealed files are')} now left out of the audit (a ledger's own file, inside another ledger's folder, or ignored), so ${k === 1 ? 'it was' : 'they were'} not checked.`,
    'unclean-stop': () => `${_plural(k, 'session', 'sessions')} did not end cleanly (no stop record before the next start: for example a crash, a forced quit or a power loss).`,
    gaps: () => `Nothing was watching during ${_plural(k, 'period', 'periods')} between sessions; changes made then are sealed with an -unwatched event and an unknown time.`,
  }
  return T[code] ? T[code]() : one
}

// Lineage summaries per step: {m: Set of measured SHA-256 leaves, u: Set of untraced ones (each capped at
// _LINEAGE_CAP; over: more were left out), cycle, empty (a step on the way recorded no inputs)}.
function _lineageSummaries(S) {
  const N = S.length
  const idx = new Int32Array(N).fill(-1), low = new Int32Array(N), onStack = new Uint8Array(N)
  const summ = new Array(N), cyc = new Uint8Array(N)
  const stack = []
  let counter = 0
  const addAll = (into, from, x) => { for (const v of from) { if (into.size >= _LINEAGE_CAP) { x.over = true; break } into.add(v) } }
  const finish = (comp) => {
    const inComp = comp.length > 1 ? new Set(comp) : null
    let direct = false
    const kids = new Set()
    let empty = false
    for (const j of comp) {
      const s = S[j]
      if (!s.ins.length) empty = true
      for (let k = 0; k < s.ins.length; k++) {
        const st = s.ins[k].state
        if (st !== 'derived') direct = true
        else if (!(inComp && inComp.has(s.inP[k].i))) kids.add(s.inP[k].i)
      }
    }
    let x
    if (!inComp && !direct && !empty && kids.size === 1) x = summ[kids.values().next().value]
    else {
      x = { m: new Set(), u: new Set(), over: false, cycle: !!inComp, empty }
      for (const j of comp) {
        for (const inp of S[j].ins) {
          if (inp.state === 'measured') { if (x.m.size < _LINEAGE_CAP) x.m.add(inp.sha256); else if (!x.m.has(inp.sha256)) x.over = true }
          else if (inp.state === 'untraced') { if (x.u.size < _LINEAGE_CAP) x.u.add(inp.sha256); else if (!x.u.has(inp.sha256)) x.over = true }
        }
      }
      for (const kd of kids) {
        const c = summ[kd]
        addAll(x.m, c.m, x)
        addAll(x.u, c.u, x)
        if (c.over) x.over = true
        if (c.cycle) x.cycle = true
        if (c.empty) x.empty = true
      }
    }
    for (const j of comp) summ[j] = x
    if (inComp) for (const j of comp) cyc[j] = 1
  }
  for (let r = 0; r < N; r++) {
    if (idx[r] !== -1) continue
    idx[r] = low[r] = counter++
    stack.push(r)
    onStack[r] = 1
    const work = [r], ei = [0]
    while (work.length) {
      const top = work.length - 1, v = work[top]
      const es = S[v].edges
      if (ei[top] < es.length) {
        const w = es[ei[top]++]
        if (idx[w] === -1) { idx[w] = low[w] = counter++; stack.push(w); onStack[w] = 1; work.push(w); ei.push(0) }
        else if (onStack[w] && idx[w] < low[v]) low[v] = idx[w]
      } else {
        work.pop()
        ei.pop()
        if (work.length) { const u = work[work.length - 1]; if (low[v] < low[u]) low[u] = low[v] }
        if (low[v] === idx[v]) {
          const comp = []
          let w
          do { w = stack.pop(); onStack[w] = 0; comp.push(w) } while (w !== v)
          finish(comp)
        }
      }
    }
  }
  return summ.map((x, j) => (cyc[j] ? { ...x, ownCycle: true } : x))
}

// signOffs: key id -> {keyId, reviewer, steps} (auditMany)
function _summaryMany(r, Ls, signOffs = new Map()) {
  const c = r.counts
  if (r.verdict === 'pass') {
    const parts = [Ls.length === 1 ? 'the ledger is intact' : `all ${formatCount(Ls.length)} ledgers are intact`]
    if (c.sealed) parts.push(_passFiles(c) || 'every sealed file is recorded as removed')
    if (c.steps) {
      const open = r.steps.filter((s) => !s.lineage.tracesToMeasured).length
      const traced = !open ? ' with every input traced' : c.steps === 1 ? ', not tracing to measurements' : `, ${formatCount(open)} of them not tracing to measurements`
      const by = (g) => `key ${g.keyId}, signed as ${_clipText(String(g.reviewer), 40)}`
      const gs = [...signOffs.values()]
      const who = []
      if (c.stepsApproved) who.push(gs.length === 1 ? `${formatCount(c.stepsApproved)} approved by ${by(gs[0])}` : `${formatCount(c.stepsApproved)} approved (${gs.map((g) => `${formatCount(g.steps.size)} by ${by(g)}`).join('; ')})`)
      if (c.stepsAwaiting) who.push(`${formatCount(c.stepsAwaiting)} awaiting review`)
      parts.push(`${_plural(c.steps, 'agent step is', 'agent steps are')} recorded${traced}: ${who.join('; ')}`)
    }
    return `Pass: ${_joinList(parts)}${c.notes ? ` (${_plural(c.notes, 'note', 'notes')})` : ''}.`
  }
  if (r.verdict === 'review') return _reviewSentence(r.forReview)
  const parts = []
  if (c.changed) parts.push(`${_plural(c.changed, 'file', 'files')} changed since ${c.changed === 1 ? 'it was' : 'they were'} sealed`)
  if (c.missing) parts.push(`${_plural(c.missing, 'file is', 'files are')} missing`)
  if (c.outputsChanged) parts.push(`${_plural(c.outputsChanged, 'agent output', 'agent outputs')} changed since ${c.outputsChanged === 1 ? 'its step' : 'their steps'} wrote ${c.outputsChanged === 1 ? 'it' : 'them'}`)
  if (c.outputsMissing) parts.push(`${_plural(c.outputsMissing, 'agent output is', 'agent outputs are')} missing`)
  const broken = Ls.filter((L) => L.report.counts.ledgerProblems)
  if (broken.length) parts.push(Ls.length === 1 ? `the ledger has ${_plural(c.ledgerProblems, 'problem', 'problems')}` : `${_plural(broken.length, 'ledger has', 'ledgers have')} problems`)
  const hf = r.expectations.heads.filter((x) => !x.ok).length, kf = r.expectations.keyIds.filter((x) => !x.ok).length
  if (hf) parts.push(hf === 1 ? 'the pinned head does not match' : `${hf} pinned heads do not match`)
  if (kf) parts.push(kf === 1 ? 'an expected key id is not found' : `${kf} expected key ids are not found`)
  if (c.unexpectedKeys) parts.push(`${_plural(c.unexpectedKeys, 'ledger is', 'ledgers are')} signed with a key not expected`)
  const sk = r.problems.filter((p) => p.code === 'station-key-not-found').length
  if (sk) parts.push(`${_plural(sk, 'station key signs', 'station keys sign')} no audited ledger`)
  if (c.ledgersNotPaired) parts.push(`${_plural(c.ledgersNotPaired, 'ledger is', 'ledgers are')} not paired with the folder ${c.ledgersNotPaired === 1 ? 'it seals' : 'they seal'}`)
  if (c.pinFileEmpty) parts.push('the pin file holds no pin lines')
  if (c.pinLedgersMissing) parts.push(`${_plural(c.pinLedgersMissing, 'pinned ledger is', 'pinned ledgers are')} missing`)
  if (c.pinFails) parts.push(`${_plural(c.pinFails, 'pin does', 'pins do')} not match`)
  if (c.ledgersNotPinned) parts.push(`the folder's own ledger is not pinned`)
  if (c.reviewMismatch) parts.push(`${_plural(c.reviewMismatch, 'review names a record', 'reviews name records')} that changed after ${c.reviewMismatch === 1 ? 'it was' : 'they were'} reviewed`)
  if (r.strict && (c.notes || c.review)) parts.push(_strictPart(c))
  return `Fail: ${_joinList(parts)}.`
}

// ---------------------------------------------------------------------------------------------------- formatting
function formatCount(n) {
  const s = String(Math.trunc(Number(n)))
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function formatBytes(n) {
  const v = Number(n)
  if (!Number.isFinite(v) || v < 0) return String(n)
  if (v < 1000) return `${v} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let x = v / 1000, i = 0
  while (x >= 999.95 && i < units.length - 1) { x /= 1000; i++ }
  return `${x < 100 ? x.toFixed(1) : Math.round(x)} ${units[i]}`
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) return 'unknown length'
  if (ms < 0) return 'negative length (the clock went back)'
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24)
  if (h < 1) return `${m} min`
  if (d < 1) return `${h} h ${m % 60} min`
  return `${d} d ${h % 24} h`
}

function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
}

// ---------------------------------------------------------------------------------------------------- report (3.9)
const _CSS = `
:root{color-scheme:light;--fg:#14171c;--muted:#5a6270;--line:#d9dde3;--soft:#f4f6f8;--ok:#0b6b3a;--okbg:#e6f4ec;--bad:#a1121b;--badbg:#fbe9ea;--note:#7a4b00;--notebg:#fdf3e1;--rev:#8a4600;--revbg:#fff1d6}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#fff;color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;overflow-wrap:anywhere}
main{max-width:960px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:1.45em;margin:0 0 4px}
h2{font-size:1.15em;margin:28px 0 8px;padding-bottom:4px;border-bottom:1px solid var(--line)}
p{margin:6px 0}
.sub{color:var(--muted);margin:0 0 16px}
.verdict{display:flex;gap:12px;align-items:flex-start;border:2px solid;border-radius:8px;padding:14px 16px;margin:8px 0 4px}
.verdict .mark{font-size:1.9em;line-height:1;font-weight:700}
.verdict .word{display:block;font-size:.93em;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.verdict .sentence{font-size:1.2em;font-weight:600}
.pass{color:var(--ok);background:var(--okbg);border-color:var(--ok)}
.fail{color:var(--bad);background:var(--badbg);border-color:var(--bad)}
.review{color:var(--rev);background:var(--revbg);border-color:var(--rev)}
.counts{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:0;padding:0;list-style:none}
.counts li{border:1px solid var(--line);border-radius:6px;padding:8px 10px}
.counts b{display:block;font-size:1.3em}
.counts span{color:var(--muted);font-size:.86em}
ul.list{margin:4px 0;padding-left:20px}
ul.list li{margin:3px 0}
.items{margin:4px 0 10px;padding-left:20px;color:var(--muted);font-size:.93em}
.none{color:var(--muted)}
table{border-collapse:collapse;width:100%;font-size:.9em;overflow-wrap:normal}
th,td{border-bottom:1px solid var(--line);padding:5px 6px;text-align:left;vertical-align:top}
th,td.nw{white-space:nowrap}
th{background:var(--soft);font-weight:600}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:0}
dt{color:var(--muted)}
dd{margin:0}
code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:.88em;overflow-wrap:anywhere;word-break:break-all}
.path{overflow-wrap:anywhere}
.st{font-weight:600;white-space:nowrap}
.st-match,.st-removed{color:var(--ok)}
.st-changed,.st-missing{color:var(--bad)}
.st-back,.st-notsealed,.st-notchecked{color:var(--note)}
.st-measured,.st-derived,.st-approved,.st-matches{color:var(--ok)}
.st-untraced,.st-question,.st-cycle,.st-rev{color:var(--rev)}
.st-rejected,.st-bad{color:var(--bad)}
.st-superseded,.st-awaiting,.st-unknown{color:var(--muted)}
ul.tree{margin:4px 0;padding-left:18px;list-style:none;border-left:1px solid var(--line)}
ul.tree li{margin:3px 0}
.step{border:1px solid var(--line);border-radius:6px;padding:8px 10px;margin:8px 0;break-inside:avoid}
.step h3{font-size:1em;margin:0 0 4px}
.tag{display:inline-block;font-size:.8em;border:1px solid var(--line);border-radius:4px;padding:0 4px;color:var(--muted)}
.wrap{overflow-x:auto}
footer{margin-top:32px;color:var(--muted);font-size:.86em}
@page{margin:14mm}
@media print{body{font-size:11px}main{max-width:none;padding:0}.verdict,.counts li,tr{break-inside:avoid}thead{display:table-header-group}h2{break-after:avoid}.wrap{overflow:visible}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
`.trim()

const _STATE_CLASS = { match: 'match', changed: 'changed', missing: 'missing', removed: 'removed', 'back after removal': 'back', 'not sealed': 'notsealed', 'not checked': 'notchecked', excluded: 'notchecked' }
const _MAX_PROBLEMS = 1000, _MAX_ITEMS = 200

function renderReportHTML(report) {
  const e = escapeHTML
  const r = report
  const L = r.ledger || {}
  const c = r.counts || {}
  if (Array.isArray(r.ledgers)) return _renderMany(r)
  const pass = r.verdict === 'pass'
  const dash = '<span class="none">unknown</span>'
  const v = (x) => (x === null || x === undefined || x === '' ? dash : e(x))
  const code = (x) => (x === null || x === undefined || x === '' ? dash : `<code>${e(x)}</code>`)
  const when = (x) => (x ? e(_when(x)) : dash)
  const out = []
  out.push('<!doctype html><html lang="en"><head><meta charset="utf-8">')
  out.push(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`)
  out.push('<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">')
  out.push(`<title>${e(`Audit report: ${_VWORD[r.verdict] ? r.verdict : 'fail'}${L.station ? `, ${L.station}` : ''}`)}</title><style>${_CSS}</style></head><body><main>`)
  out.push(`<h1>Immutable QC audit report</h1><p class="sub">${e(r.method && r.method.auditedAt ? `Audited ${_when(r.method.auditedAt)}, ${r.method.where}` : '')}${L.station ? ` · station ${e(L.station)}` : ''}</p>`)

  // 1. verdict
  out.push(_verdictHTML(r))
  if (r.strict) out.push('<p class="sub">Strict mode: items for review and notes count as failures.</p>')

  // 2. counts
  const cnt = [
    ['Files sealed', c.sealed], ['Match', c.match], ['Changed', c.changed], ['Missing', c.missing], ['Removed (recorded)', c.removed],
    ['Back after removal', c.backAfterRemoval], ['Not sealed', c.notSealed], ['Not checked', c.notChecked], ['Records', c.records], ['Problems', c.problems], ['Notes', c.notes],
  ]
  out.push(`<h2>Counts</h2><ul class="counts">${cnt.map(([k, n]) => `<li><b>${e(formatCount(n || 0))}</b><span>${e(k)}</span></li>`).join('')}</ul>`)
  if (!r.filesChecked) out.push('<p class="sub">The files were not checked: this audit covers the ledger only.</p>')

  // 3. problems
  const probs = r.problems || []
  out.push('<h2>Problems</h2>')
  if (!probs.length) out.push('<p class="none">None.</p>')
  else {
    out.push(`<ul class="list">${probs.slice(0, _MAX_PROBLEMS).map((p) => `<li>${e(p.message)}</li>`).join('')}</ul>`)
    if (probs.length > _MAX_PROBLEMS) out.push(`<p>${e(`And ${formatCount(probs.length - _MAX_PROBLEMS)} more problems (all of them are in the JSON report).`)}</p>`)
  }

  // 3b. for review
  out.push(_groupsHTML('For review', r.forReview || [], 'Recorded changes: not failures, but each one needs a look (files expected to change can be named with allowChanges).'))
  const allowed = (r.allowChanges && r.allowChanges.matched) || []
  if (allowed.length) out.push(`<p class="sub">${e(`${_plural(allowed.length, 'recorded change matches', 'recorded changes match')} the files expected to change (${(r.allowChanges.patterns || []).join(', ')}):`)}</p><ul class="items">${allowed.slice(0, _MAX_ITEMS).map((x) => `<li class="path">${e(x)}</li>`).join('')}${allowed.length > _MAX_ITEMS ? `<li>${e(`and ${formatCount(allowed.length - _MAX_ITEMS)} more`)}</li>` : ''}</ul>`)

  // 4. notes
  const notes = r.notes || []
  out.push(`<h2>Notes</h2>${r.strict ? '' : '<p class="sub">Notes are not failures.</p>'}`)
  if (!notes.length) out.push('<p class="none">None.</p>')
  else {
    out.push('<ul class="list">')
    for (const n of notes) {
      const items = n.items || []
      out.push(`<li>${e(n.message)}${items.length ? `<ul class="items">${items.slice(0, _MAX_ITEMS).map((x) => `<li class="path">${e(x)}</li>`).join('')}${items.length > _MAX_ITEMS ? `<li>${e(`and ${formatCount(items.length - _MAX_ITEMS)} more`)}</li>` : ''}</ul>` : ''}</li>`)
    }
    out.push('</ul>')
  }

  // 5. ledger
  const head = L.head
  out.push('<h2>Ledger</h2><dl>')
  out.push(`<dt>Ledger id</dt><dd>${code(L.ledgerId)}</dd><dt>Station</dt><dd>${v(L.station)}</dd><dt>Key id</dt><dd>${code(L.keyId)}</dd>`)
  out.push(`<dt>Public key</dt><dd>${code(L.publicKey)}</dd><dt>Algorithm</dt><dd>${v(L.alg)}</dd>`)
  out.push(`<dt>Records</dt><dd>${e(formatCount(L.records || 0))}${L.firstProblemLine ? e(` (${formatCount(L.goodRecords || 0)} before the first problem, on line ${L.firstProblemLine})`) : ''}</dd>`)
  out.push(`<dt>Head</dt><dd>${head ? `record ${e(head.n)}, link <code>${e(head.h)}</code>` : dash}</dd>`)
  out.push(`<dt>Head to pin</dt><dd>${head ? code(formatHead(head)) : dash}</dd><dt>Created</dt><dd>${when(L.createdAt)}</dd>`)
  if (L.ctx) out.push(`<dt>Context <span class="tag">not sealed</span></dt><dd>${code(JSON.stringify(L.ctx))}</dd>`)
  out.push('</dl>')
  const ex = r.expectations || {}
  if (ex.head || ex.keyId) {
    out.push('<h2>Expectations</h2><ul class="list">')
    for (const x of [ex.head, ex.keyId].filter(Boolean)) out.push(`<li><span class="st ${x.ok ? 'st-match' : 'st-changed'}">${x.ok ? 'Matches' : 'Does not match'}</span>: ${e(x.message)}</li>`)
    out.push('</ul>')
  }

  // 6. watch sessions
  const ss = r.sessions || []
  out.push('<h2>Watch sessions</h2>')
  if (!ss.length) out.push('<p class="none">None recorded.</p>')
  else {
    out.push('<div class="wrap"><table><thead><tr><th scope="col">Kind</th><th scope="col">Started</th><th scope="col">Stopped</th><th scope="col">Ended</th><th scope="col">Files sealed</th></tr></thead><tbody>')
    for (const s of ss) {
      const ended = s.type === 'scan' ? 'one scan' : s.open ? 'still running, or stopped without a record' : s.clean ? 'cleanly' : 'not cleanly'
      out.push(`<tr><td>${s.type === 'scan' ? 'Scan' : 'Watch'}</td><td>${s.startN ? `record ${e(s.startN)}, ${when(s.start)}` : dash}</td><td>${s.stopN ? `record ${e(s.stopN)}, ${when(s.stop)}` : s.endedByN ? e(`no stop record (next start: record ${s.endedByN})`) : '<span class="none">none</span>'}</td><td class="${s.clean === false ? 'st st-changed' : ''}">${e(ended)}</td><td>${e(formatCount(s.files || 0))}</td></tr>`)
    }
    out.push('</tbody></table></div>')
    const gaps = r.gaps || []
    out.push(gaps.length ? `<p>${e(`Gaps between sessions: ${gaps.length}.`)}</p><ul class="items">${gaps.slice(0, _MAX_ITEMS).map((g) => `<li>${e(`From ${_when(g.from)} to ${_when(g.to)} (${formatDuration(g.ms)}), between record ${g.afterN} and record ${g.beforeN}`)}</li>`).join('')}</ul>` : '<p class="sub">No gaps between sessions.</p>')
  }

  // 7. files
  const files = r.files || []
  out.push(`<h2>Files</h2><p class="sub">${e(`${formatCount(files.length)} ${files.length === 1 ? 'path' : 'paths'}. Paths are shown as stored: "%", "|" and control characters are written as %XX.`)}</p>`)
  if (files.length) {
    out.push('<div class="wrap"><table><thead><tr><th scope="col">Path</th><th scope="col">State</th><th scope="col">Size</th><th scope="col">SHA-256</th><th scope="col">Versions</th></tr></thead><tbody>')
    for (const f of files) {
      const sz = f.present ? f.present.bytes : f.sealed ? f.sealed.bytes : null
      let sha = f.sealed ? `<code>${e(f.sealed.sha256)}</code>` : f.present ? `<code>${e(f.present.sha256)}</code>` : dash
      if (f.state === 'changed' || (f.state === 'back after removal' && f.sealed && f.present && f.present.sha256 !== f.sealed.sha256)) sha = `sealed <code>${e(f.sealed.sha256)}</code><br>now <code>${e(f.present.sha256)}</code>`
      let st = e(f.state)
      if (f.matchesN) st += `<br><span class="none">${e(`matches record ${f.matchesN}`)}</span>`
      out.push(`<tr><td class="path">${e(f.path)}</td><td class="st st-${_STATE_CLASS[f.state] || 'notchecked'}">${st}</td><td class="nw">${sz !== null && sz !== undefined ? e(formatBytes(sz)) : dash}</td><td>${sha}</td><td>${e(f.versions)}</td></tr>`)
    }
    out.push('</tbody></table></div>')
  }

  // 8. method
  const m = r.method || {}
  out.push('<h2>Method</h2><p>Recomputed:</p><ul class="list">')
  for (const x of m.recomputed || []) out.push(`<li>${e(x)}</li>`)
  out.push('</ul><dl>')
  out.push(`<dt>Format</dt><dd>${v(m.format)}</dd><dt>Tool</dt><dd>${v(m.tool)}${m.core ? e(` (core ${m.core})`) : ''}</dd><dt>When</dt><dd>${when(m.auditedAt)}</dd><dt>Where</dt><dd>${v(m.where)}</dd>`)
  out.push('</dl><p class="sub">A pass shows each file is byte for byte the one that was sealed, and that the ledger has not been edited, reordered or cut since it was signed. It does not show a file was right when it was written, and it does not cover a change made before the file was sealed.</p>')

  // 9. how to re-run
  out.push(`<h2>How to re-run this audit</h2><ul class="list">${(r.rerun || []).map((x) => `<li>${e(x)}</li>`).join('')}</ul>`)
  out.push(`<footer>${e(`${AUDIT_FORMAT} version ${r.version || 1}. The machine-readable form of this report is its JSON.`)}</footer>`)
  out.push('</main></body></html>\n')
  return out.join('')
}

const _VWORD = { pass: 'Pass', review: 'Review', fail: 'Fail' }
const _VMARK = { pass: '&#10003;', review: '!', fail: '&#10007;' }
const _MAX_STEPS = 500, _MAX_LINEAGE = 200, _MAX_REVIEWS = 500, _MAX_FILES = 1000, _MAX_PINS = 200, _MAX_TREE = 400

function _verdictHTML(r) {
  const k = _VWORD[r.verdict] ? r.verdict : 'fail'
  const sentence = String(r.summary || '').replace(/^(?:Pass|Review|Fail): /, '').replace(/^./, (ch) => ch.toUpperCase())
  return `<section aria-label="Verdict" class="verdict ${k}"><span class="mark" aria-hidden="true">${_VMARK[k]}</span><div><span class="word">${_VWORD[k]}</span><span class="sentence">${escapeHTML(sentence)}</span></div></section>`
}

function _groupsHTML(title, groups, sub) {
  const e = escapeHTML
  const out = [`<h2>${e(title)}</h2>`]
  if (sub && groups.length) out.push(`<p class="sub">${e(sub)}</p>`)
  if (!groups.length) { out.push('<p class="none">None.</p>'); return out.join('') }
  out.push('<ul class="list">')
  for (const g of groups) {
    const items = g.items || []
    out.push(`<li>${e(g.message)}${items.length ? `<ul class="items">${items.slice(0, _MAX_ITEMS).map((x) => `<li class="path">${e(x)}</li>`).join('')}${items.length > _MAX_ITEMS ? `<li>${e(`and ${formatCount(items.length - _MAX_ITEMS)} more (all of them are in the JSON report)`)}</li>` : ''}</ul>` : ''}</li>`)
  }
  out.push('</ul>')
  return out.join('')
}

const _cls = (s) => String(s).replace(/[^a-z]+/gi, '').toLowerCase()

function _renderMany(r) {
  const e = escapeHTML
  const c = r.counts || {}
  const dash = '<span class="none">unknown</span>'
  const code = (x) => (x === null || x === undefined || x === '' ? dash : `<code>${e(x)}</code>`)
  const when = (x) => (x ? e(_when(x)) : dash)
  const ledgers = r.ledgers || []
  const lname = (i) => (ledgers[i] ? ledgers[i].label : `ledger ${Number(i) + 1}`)
  const stepBy = new Map((r.steps || []).map((s) => [`${s.ledger}:${s.n}`, s]))
  const stepText = (ref) => {
    if (!ref) return ''
    const s = stepBy.get(`${ref.ledger}:${ref.n}`)
    return `${lname(ref.ledger)}, record ${ref.n}${s ? ` (${s.actor}: ${_clipText(s.action, 80)})` : ''}`
  }
  const st = (state, label) => `<span class="st st-${_cls(state === 'changed' || state === 'missing' ? 'bad' : state === 'not checked' ? 'unknown' : state === 'awaiting review' ? 'awaiting' : state === 'unknown ledger' ? 'unknown' : state)}">${e(label || state)}</span>`
  const out = []
  out.push('<!doctype html><html lang="en"><head><meta charset="utf-8">')
  out.push(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`)
  out.push('<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">')
  out.push(`<title>${e(`Audit report: ${_VWORD[r.verdict] ? r.verdict : 'fail'}, ${_plural(ledgers.length, 'ledger', 'ledgers')}`)}</title><style>${_CSS}</style></head><body><main>`)
  out.push(`<h1>Immutable QC audit report</h1><p class="sub">${e(r.method && r.method.auditedAt ? `Audited ${_when(r.method.auditedAt)}, ${r.method.where} · ${_plural(ledgers.length, 'ledger', 'ledgers')}` : '')}</p>`)
  out.push(_verdictHTML(r))
  if (r.strict) out.push('<p class="sub">Strict mode: items for review and notes count as failures.</p>')

  // counts
  const cnt = [
    ['Ledgers', c.ledgers], ['Records', c.records], ['Files sealed', c.sealed], ['Match', c.match], ['Changed', c.changed], ['Missing', c.missing],
    ['Agent steps', c.steps], ['Inputs measured', c.measuredInputs], ['Inputs derived', c.derivedInputs], ['Inputs untraced', c.untracedInputs],
    ['Outputs', c.outputs], ['Reviews', c.reviews], ['Problems', c.problems], ['For review', c.review], ['Notes', c.notes],
  ]
  out.push(`<h2>Counts</h2><ul class="counts">${cnt.map(([k, n]) => `<li><b>${e(formatCount(n || 0))}</b><span>${e(k)}</span></li>`).join('')}</ul>`)

  // problems, for review, notes
  const probs = r.problems || []
  out.push('<h2>Problems</h2>')
  if (!probs.length) out.push('<p class="none">None.</p>')
  else {
    out.push(`<ul class="list">${probs.slice(0, _MAX_PROBLEMS).map((p) => `<li>${e(p.message)}</li>`).join('')}</ul>`)
    if (probs.length > _MAX_PROBLEMS) out.push(`<p>${e(`And ${formatCount(probs.length - _MAX_PROBLEMS)} more problems (all of them are in the JSON report).`)}</p>`)
  }
  out.push(_groupsHTML('For review', r.forReview || [], 'Not failures, but each one needs a look by a person. Each is recorded.'))
  out.push(_groupsHTML('Notes', r.notes || [], r.strict ? '' : 'Notes are not failures.'))

  // ledgers
  out.push(`<h2>Ledgers audited</h2>`)
  out.push('<div class="wrap"><table><thead><tr><th scope="col">Ledger</th><th scope="col">Role</th><th scope="col">Station</th><th scope="col">Key id</th><th scope="col">Head</th><th scope="col">Records</th><th scope="col">On its own</th></tr></thead><tbody>')
  for (const L of ledgers) {
    out.push(`<tr><td class="path">${e(L.label)}${L.ledgerPath ? `<br><span class="none">${e(L.ledgerPath)}</span>` : ''}</td><td>${e(L.role)}</td><td>${L.station ? e(L.station) : dash}</td><td>${code(L.keyId)}</td><td>${L.head ? `<code>${e(formatHead(L.head))}</code>` : dash}</td><td>${e(formatCount(L.records || 0))}</td><td class="st ${L.verdict === 'pass' ? 'st-match' : L.verdict === 'review' ? 'st-rev' : 'st-changed'}">${e(L.intact ? (L.verdict || '') : 'ledger has problems')}</td></tr>`)
  }
  out.push('</tbody></table></div>')

  // agent steps
  const steps = r.steps || []
  out.push(`<h2>Agent steps</h2>`)
  if (!steps.length) out.push('<p class="none">No agent step is recorded in the ledgers audited.</p>')
  else {
    out.push(`<p class="sub">${e(`${_plural(steps.length, 'step', 'steps')}. A recorded step shows what the agent said it read and wrote, and that those bytes are unchanged; it does not show the analysis was right, or that the agent reported every file it touched.`)}</p>`)
    for (const s of steps.slice(0, _MAX_STEPS)) {
      const rv = s.review || { state: 'awaiting review', decisions: [] }
      out.push(`<div class="step"><h3>${e(`${s.label}, record ${s.n}: ${s.actor}`)}</h3><dl>`)
      out.push(`<dt>Action</dt><dd>${e(s.action)}</dd><dt>Tool</dt><dd>${s.tool === '-' ? '<span class="none">not recorded</span>' : e(s.tool)}</dd><dt>Time</dt><dd>${when(s.at)}</dd>`)
      out.push(`<dt>Review</dt><dd>${st(rv.state)}${rv.decisions.length ? `<ul class="items">${rv.decisions.map((d) => `<li>${e(`${d.decision} by ${d.reviewer}, ${_when(d.at)}${d.note ? `: ${d.note}` : ''}${d.latest ? '' : ' (superseded by a later decision of the same reviewer)'}`)}</li>`).join('')}</ul>` : ''}</dd>`)
      out.push(`<dt>Inputs</dt><dd>${s.inputs.length ? `<ul class="items">${s.inputs.map((x) => {
        let why = ''
        if (x.state === 'measured' && x.measured && x.measured[0]) { const m = x.measured[0]; why = `sealed by ${m.station || lname(m.ledger)} as ${m.path} in record ${m.n}, ${_when(m.observedAt)}` }
        else if (x.state === 'derived') why = `written by ${stepText(x.step)}`
        else if (x.state === 'untraced') why = 'matches nothing measured or derived in the ledgers audited'
        const ch = x.changedAfter ? `<br><span class="st st-rev">${e(x.changedAfter.afterUse ? `the file changed after this step used it (sealed again in record ${x.changedAfter.n}, ${_when(x.changedAfter.observedAt)})` : `an earlier version: sealed again in record ${x.changedAfter.n}, ${_when(x.changedAfter.observedAt)}, before this step`)}</span>` : ''
        return `<li>${st(x.state)} <span class="path">${e(x.path)}</span> <span class="none">${e(`${formatBytes(x.bytes)} · ${x.sha256.slice(0, 16)}… · ${why}`)}</span>${ch}</li>`
      }).join('')}</ul>` : '<span class="none">none recorded</span>'}</dd>`)
      out.push(`<dt>Outputs</dt><dd><ul class="items">${s.outputs.map((x) => `<li>${st(x.state)} <span class="path">${e(x.path)}</span> <span class="none">${e(`${formatBytes(x.bytes)} · ${x.sha256.slice(0, 16)}…${x.state === 'superseded' ? ` · written again by ${stepText(x.supersededBy)}` : ''}${x.state === 'changed' && x.present ? ` · now ${x.present.sha256.slice(0, 16)}…${x.matchesStep ? `, the version written in record ${x.matchesStep.n}` : ''}` : ''}`)}</span></li>`).join('')}</ul></dd>`)
      out.push(`<dt>Traces to</dt><dd>${e(s.lineage ? s.lineage.sentence : '')}</dd></dl></div>`)
    }
    if (steps.length > _MAX_STEPS) out.push(`<p>${e(`And ${formatCount(steps.length - _MAX_STEPS)} more steps (all of them are in the JSON report).`)}</p>`)
  }

  // lineage
  const lo = (r.lineage && r.lineage.outputs) || []
  out.push('<h2>Trace to measurements</h2>')
  if (!lo.length) out.push('<p class="none">No agent output to trace.</p>')
  else {
    out.push(`<p class="sub">${e(`Each output, traced back through the steps that wrote its inputs to the files the instruments sealed (at most ${(r.lineage && r.lineage.maxDepth) || 32} steps deep).`)}</p><ul class="list">`)
    let shown = 0
    const tree = (nodes) => {
      const parts = []
      for (const nd of nodes || []) {
        if (shown >= _MAX_TREE) { parts.push(`<li class="none">${e('and more (the JSON report holds the whole tree)')}</li>`); break }
        shown++
        if (nd.stop === 'size') { parts.push(`<li class="none">${e(`${formatCount(nd.more)} more inputs, left out of this tree`)}</li>`); continue }
        let why = ''
        if (nd.state === 'measured' && nd.measured) why = `sealed by ${nd.measured.station || lname(nd.measured.ledger)} in record ${nd.measured.n}, ${_when(nd.measured.observedAt)}`
        else if (nd.state === 'derived') why = `written by ${stepText(nd.step)}${nd.stop === 'cycle' ? ': a cycle, not followed again' : nd.stop === 'shown above' ? ': shown above' : nd.stop === 'depth' ? ': deeper steps are not shown' : ''}`
        else why = 'nothing measured or derived'
        parts.push(`<li>${st(nd.stop === 'cycle' ? 'cycle' : nd.state)} <span class="path">${e(nd.path)}</span> <span class="none">${e(why)}</span>${nd.inputs && nd.inputs.length ? `<ul class="tree">${tree(nd.inputs)}</ul>` : ''}</li>`)
      }
      return parts.join('')
    }
    for (const o of lo.slice(0, _MAX_LINEAGE)) {
      out.push(`<li><span class="path"><b>${e(o.path)}</b></span> ${st(o.tracesToMeasured ? 'measured' : o.cycle ? 'cycle' : 'untraced', o.tracesToMeasured ? 'traced' : 'not fully traced')} <span class="none">${e(`${lname(o.ledger)}, record ${o.n}: ${o.sentence}`)}</span>`)
      if (o.tree && shown < _MAX_TREE) out.push(`<ul class="tree">${tree(o.tree.inputs)}</ul>`)
      out.push('</li>')
    }
    out.push('</ul>')
    if (lo.length > _MAX_LINEAGE) out.push(`<p>${e(`And ${formatCount(lo.length - _MAX_LINEAGE)} more outputs (all of them are in the JSON report).`)}</p>`)
  }

  // reviews
  const rvs = r.reviews || []
  out.push('<h2>Reviews</h2>')
  if (!rvs.length) out.push('<p class="none">No review is recorded in the ledgers audited.</p>')
  else {
    out.push('<p class="sub">A review signed in a browser identifies that browser’s key, not a person.</p><div class="wrap"><table><thead><tr><th scope="col">Reviewer</th><th scope="col">Decision</th><th scope="col">When</th><th scope="col">Records reviewed</th><th scope="col">Note</th></tr></thead><tbody>')
    for (const x of rvs.slice(0, _MAX_REVIEWS)) {
      const subs = x.subjects.slice(0, 20).map((sj) => `${st(sj.state === 'matches' ? 'matches' : sj.state === 'changed' ? 'changed' : 'unknown ledger')} ${e(sj.ledger !== undefined ? `${lname(sj.ledger)}, record ${sj.n}${sj.kind ? ` (${sj.kind}${sj.path ? `: ${sj.path}` : ''})` : ''}` : `ledger ${sj.ledgerId}, record ${sj.n}`)}`).join('<br>') + (x.subjects.length > 20 ? `<br>${e(`and ${x.subjects.length - 20} more`)}` : '')
      out.push(`<tr><td>${e(x.reviewer)}</td><td>${st(x.decision)}</td><td class="nw">${when(x.at)}</td><td>${subs}</td><td>${x.note ? e(x.note) : '<span class="none">none</span>'}</td></tr>`)
    }
    out.push('</tbody></table></div>')
    if (rvs.length > _MAX_REVIEWS) out.push(`<p>${e(`And ${formatCount(rvs.length - _MAX_REVIEWS)} more reviews (all of them are in the JSON report).`)}</p>`)
  }

  // expectations
  const ex = r.expectations || {}
  const exl = [...(ex.heads || []), ...(ex.keyIds || [])]
  const pins = ex.pins || []
  if (exl.length || pins.length) {
    out.push('<h2>Expectations and pins</h2><ul class="list">')
    for (const x of exl) out.push(`<li><span class="st ${x.ok ? 'st-match' : 'st-changed'}">${x.ok ? 'Matches' : 'Does not match'}</span>: ${e(x.message)}</li>`)
    for (const x of pins.slice(0, _MAX_PINS)) out.push(`<li><span class="st ${x.ok === null ? 'st-unknown' : x.ok ? 'st-match' : 'st-changed'}">${x.ok === null ? 'Not audited' : x.ok ? 'Matches' : 'Does not match'}</span>: ${e(x.message)}</li>`)
    out.push('</ul>')
    if (pins.length > _MAX_PINS) out.push(`<p>${e(`And ${formatCount(pins.length - _MAX_PINS)} more pins (all of them are in the JSON report).`)}</p>`)
  }

  // files
  const files = (r.files || []).slice().sort((a, b) => _fileRank(a) - _fileRank(b))
  out.push(`<h2>Files</h2><p class="sub">${e(`${formatCount(files.length)} ${files.length === 1 ? 'path' : 'paths'} sealed by the ledgers audited (problems first). Paths are shown as stored: "%", "|" and control characters are written as %XX.`)}</p>`)
  if (files.length) {
    out.push('<div class="wrap"><table><thead><tr><th scope="col">Ledger</th><th scope="col">Path</th><th scope="col">State</th><th scope="col">Size</th><th scope="col">SHA-256</th><th scope="col">Versions</th></tr></thead><tbody>')
    for (const f of files.slice(0, _MAX_FILES)) {
      const sz = f.present ? f.present.bytes : f.sealed ? f.sealed.bytes : null
      let sha = f.sealed ? `<code>${e(f.sealed.sha256)}</code>` : f.present ? `<code>${e(f.present.sha256)}</code>` : dash
      if (f.state === 'changed' && f.sealed && f.present) sha = `sealed <code>${e(f.sealed.sha256)}</code><br>now <code>${e(f.present.sha256)}</code>`
      out.push(`<tr><td>${e(lname(f.ledger))}</td><td class="path">${e(f.path)}</td><td class="st st-${_STATE_CLASS[f.state] || 'notchecked'}">${e(f.state)}${f.matchesN ? `<br><span class="none">${e(`matches record ${f.matchesN}`)}</span>` : ''}</td><td class="nw">${sz !== null && sz !== undefined ? e(formatBytes(sz)) : dash}</td><td>${sha}</td><td>${e(f.versions)}</td></tr>`)
    }
    out.push('</tbody></table></div>')
    if (files.length > _MAX_FILES) out.push(`<p>${e(`And ${formatCount(files.length - _MAX_FILES)} more files (all of them are in the JSON report).`)}</p>`)
  }

  // method, re-run
  const m = r.method || {}
  out.push('<h2>Method</h2><p>Recomputed:</p><ul class="list">')
  for (const x of m.recomputed || []) out.push(`<li>${e(x)}</li>`)
  out.push('</ul><dl>')
  out.push(`<dt>Format</dt><dd>${m.format ? e(m.format) : dash}</dd><dt>Tool</dt><dd>${m.tool ? e(m.tool) : dash}${m.core ? e(` (core ${m.core})`) : ''}</dd><dt>When</dt><dd>${when(m.auditedAt)}</dd><dt>Where</dt><dd>${m.where ? e(m.where) : dash}</dd>`)
  out.push('</dl><p class="sub">A pass shows each sealed file is byte for byte the one that was sealed, that each ledger has not been edited, reordered or cut since it was signed, and that every input of every recorded agent step matches a sealed measurement or the output of another recorded step. It does not show a file or an analysis was right, that an agent reported every file it touched, or a change made before a file was sealed. Each ledger is a local file signed by its own key; the ledgers are joined only here, by content.</p>')
  out.push(`<h2>How to re-run this audit</h2><ul class="list">${(r.rerun || []).map((x) => `<li>${e(x)}</li>`).join('')}</ul>`)
  out.push(`<footer>${e(`${AUDIT_FORMAT} version ${r.version || 1}. The machine-readable form of this report is its JSON.`)}</footer>`)
  out.push('</main></body></html>\n')
  return out.join('')
}

const _fileRank = (f) => (f.state === 'changed' || f.state === 'missing' ? 0 : f.state === 'match' || f.state === 'removed' ? 2 : 1)

return { VERSION, FORMAT, FORMAT_VERSION, AUDIT_FORMAT, ALG, LEDGER_DIR, LEDGER_FILE, LEDGER_PATH, HEADER_KEYS, RECORD_KEYS, KINDS, DECISIONS, REF_LIMIT, MODE_EVENTS, DEFAULT_IGNORES, toHex, fromHex, isHex, Sha256, sha256Hex, isSealedText, isTime, isReadingTime, encodePath, validatePath, decodePath, isLedgerFolderPath, isNeverDataPath, ignoreMatcher, payloadOf, fingerprintOf, genesisOf, linkOf, generateKeyPair, publicKeyHex, importPublicKeyHex, exportPrivateJwk, importPrivateJwk, publicKeyHexOfJwk, keyIdOf, sigProblem, isLowS, normalizeLowS, signLink, verifyLink, keyMatches, verifyLinks, encodeRef, parseRef, encodeRefList, parseRefList, encodeSubject, parseSubject, encodeSubjectList, parseSubjectList, canonicalJSON, serializeLine, createHeader, createRecord, createRecords, parseLedger, verifyLedger, extendVerified, isFirstScan, planSeal, parseHead, formatHead, audit, planStep, planReview, discoverLedgers, parsePinLines, formatPinLine, auditMany, formatCount, formatBytes, formatDuration, escapeHTML, renderReportHTML }
})()

// ---------------------------------------------------------------------------------------------- agent/src/util.mjs
const __iqc_util = (() => {
// Small shared pieces of the agent: version, errors, time and a promise pool.
const { VERSION, isTime } = __core

// The agent's version is core's: they ship together (agent/package.json says the same; a test checks it).
const AGENT_VERSION = VERSION
const AGENT = `immutableqc-cli/${VERSION}`

// Exit codes. Audit: 0 pass, 1 fail, 2 usage or read error. The other commands: 0 done, 1 refused or failed (a broken
// ledger, a missing key, a held lock, a write error), 2 usage or read error.
const EXIT_OK = 0
const EXIT_FAIL = 1
const EXIT_USAGE = 2
const EXIT_REVIEW = 3

// An error meant for the person at the terminal: its message is shown as is, without a stack trace.
class UserError extends Error {
  constructor(message, code = EXIT_FAIL) {
    super(message)
    this.name = 'UserError'
    this.exitCode = code
  }
}

const usageError = (message) => new UserError(message, EXIT_USAGE)

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(done, Math.max(0, ms))
    function done() { clearTimeout(t); if (signal) signal.off(done); resolve() }
    if (signal) signal.on(done)
  })
}

// A tiny event for waking a sleep early (a stop request).
class Wake {
  constructor() { this.fns = new Set() }
  on(fn) { this.fns.add(fn) }
  off(fn) { this.fns.delete(fn) }
  fire() { for (const fn of [...this.fns]) fn() }
}

// Runs fn over items with at most `limit` running at once.
async function pool(items, limit, fn) {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
}

// A file's modification time as the ledger's time text (whole milliseconds), or null when it has none that fits.
function isoOf(ms) {
  try {
    const s = new Date(Math.floor(ms)).toISOString()
    return isTime(s) ? s : null
  } catch {
    return null
  }
}

const whenUTC = (iso) => (typeof iso === 'string' && iso.length >= 19 ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC` : String(iso))

function clock(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

return { AGENT_VERSION, AGENT, EXIT_OK, EXIT_FAIL, EXIT_USAGE, EXIT_REVIEW, UserError, usageError, sleep, Wake, pool, isoOf, whenUTC, clock, plural }
})()

// ---------------------------------------------------------------------------------------------- agent/src/args.mjs
const __iqc_args = (() => {
// The command line: iqc <command> [folder] [options]. Options may come before or after the folder; --name value and
// --name=value both work; "--" ends the options.
const { parseHead, isSealedText } = __core
const { usageError } = __iqc_util

const COMMANDS = ['watch', 'seal', 'audit', 'head', 'status', 'record', 'trace', 'review', 'mcp', 'help']
const VALUE = ['ledger', 'key', 'station', 'interval', 'settle', 'ignore', 'report', 'json', 'expect-head', 'expect-key', 'allow-changes', 'pin-file',
  'root', 'actor', 'action', 'tool', 'in', 'out', 'in-ref', 'search', 'reviewer', 'decision', 'note', 'station-key', 'reviewer-key']
const FLAG = ['quiet', 'no-color', 'strict', 'help', 'version']
// options that may be given more than once (a list); --ledger is a list only for iqc audit
const REPEAT = ['ignore', 'allow-changes', 'in', 'out', 'in-ref', 'search', 'ledger', 'expect-head', 'expect-key', 'station-key', 'reviewer-key']
const PATHS = ['ledger', 'key', 'report', 'json', 'pin-file', 'root', 'in', 'out', 'search']
// the options of each command (--quiet, --no-color, --help and --version go with every command)
const OLD = ['ledger', 'key', 'station', 'interval', 'settle', 'ignore']
const OPTIONS = {
  watch: [...OLD, 'pin-file'],
  seal: [...OLD, 'pin-file'],
  audit: [...OLD, 'report', 'json', 'expect-head', 'expect-key', 'strict', 'allow-changes', 'pin-file', 'station-key', 'reviewer-key'],
  head: OLD,
  status: OLD,
  record: ['root', 'actor', 'action', 'tool', 'in', 'out', 'in-ref', 'search', 'ledger', 'key', 'station', 'json', 'pin-file', 'station-key'],
  trace: ['search', 'json', 'ignore', 'station-key', 'reviewer-key'],
  review: ['reviewer', 'decision', 'note', 'search', 'ledger', 'key', 'station', 'json', 'pin-file'],
  mcp: ['root', 'actor', 'tool', 'search', 'ledger', 'key', 'station', 'pin-file', 'ignore', 'allow-changes', 'station-key', 'reviewer-key'],
}
const ALWAYS = ['quiet', 'no-color', 'help', 'version']
const owners = (name) => Object.keys(OPTIONS).filter((c) => OPTIONS[c].includes(name))
const orList = (a) => (a.length <= 2 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`)

// Windows: a quoted folder that ends in a backslash ("D:\Results\") reaches the program as D:\Results" (the backslash
// escapes the quote), and a path quoted with single quotes in cmd.exe keeps its quotes. Both are cleaned up here, on
// Windows only (elsewhere a quote is a legal file name character).
function cleanPathArg(s, platform = process.platform) {
  if (typeof s !== 'string' || platform !== 'win32') return s
  let t = s.trim()
  if (t.length >= 2 && ((t[0] === '"' && t.endsWith('"')) || (t[0] === "'" && t.endsWith("'")))) t = t.slice(1, -1)
  else if (t.endsWith('"') && !t.slice(0, -1).includes('"')) t = t.slice(0, -1)
  return t
}

function seconds(name, v, { min, max }) {
  const n = Number(String(v).trim())
  if (String(v).trim() === '' || !Number.isFinite(n) || n < min || n > max) throw usageError(`--${name} takes a number of seconds from ${min} to ${max}, not ${JSON.stringify(v)}.`)
  return n
}

function stationProblem(s) {
  if (typeof s !== 'string' || s.length === 0) return 'it is empty'
  if (!isSealedText(s)) return 'it holds "|" or a control character'
  if ([...s].length > 64) return 'it is longer than 64 characters'
  return null
}

// --expect-head: <record number>:<link>, or <ledger id>:<record number>:<link> (iqc head prints the second form) ->
// {ledgerId | null, n, h}
function expectHead(text) {
  const m = /^\s*(?:([0-9a-fA-F]{32})[\s:]+)?(.+?)\s*$/.exec(String(text))
  try {
    const hd = parseHead(m[2])
    return { ledgerId: m[1] ? m[1].toLowerCase() : null, n: hd.n, h: hd.h }
  } catch {
    throw usageError(`--expect-head ${JSON.stringify(text)} is not a head. A head is written <ledger id>:<record number>:<64 hex link>, as iqc head prints it (the ledger id may be left out when one ledger is audited).`)
  }
}

function keyId(name, v, how) {
  const k = String(v).trim()
  if (!/^[0-9a-fA-F]{16}$/.test(k)) throw usageError(`--${name} ${JSON.stringify(v)} is not a key id. A key id is 16 hex characters, ${how}.`)
  return k.toLowerCase()
}

// -> { command, folder, opts, help, version }
function parseArgs(argv, { platform = process.platform } = {}) {
  const opts = { ignore: [] }
  const pos = []
  let help = false, version = false, ended = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!ended && a === '--') { ended = true; continue }
    if (!ended && a.startsWith('--')) {
      let name = a.slice(2), val
      const eq = name.indexOf('=')
      if (eq >= 0) { val = name.slice(eq + 1); name = name.slice(0, eq) }
      if (VALUE.includes(name)) {
        if (val === undefined) {
          if (i + 1 >= argv.length) throw usageError(`--${name} needs a value.`)
          val = argv[++i]
        }
        if (name === 'ignore' || name === 'allow-changes') {
          if (val === '') throw usageError(`--${name} needs a pattern, for example --${name} "*.bak".`)
          ;(opts[name] ||= []).push(val)
        } else if (REPEAT.includes(name)) {
          if (val === '') throw usageError(`--${name} needs a value.`)
          ;(opts[name] ||= []).push(PATHS.includes(name) ? cleanPathArg(val, platform) : val)
        } else {
          if (name in opts) throw usageError(`--${name} is given twice.`)
          opts[name] = PATHS.includes(name) ? cleanPathArg(val, platform) : val
        }
      } else if (FLAG.includes(name)) {
        if (val !== undefined) throw usageError(`--${name} takes no value.`)
        if (name === 'help') help = true
        else if (name === 'version') version = true
        else opts[name] = true
      } else {
        throw usageError(`Unknown option --${name}. Run "iqc help" for the options.`)
      }
    } else if (!ended && (a === '-h' || a === '-?')) help = true
    else if (!ended && (a === '-v' || a === '-V')) version = true
    else if (!ended && a.length > 1 && a.startsWith('-')) throw usageError(`Unknown option ${a}. Run "iqc help" for the options.`)
    else pos.push(a)
  }
  const command = pos.length ? pos.shift() : null
  if (command !== null && !COMMANDS.includes(command)) {
    throw usageError(`Unknown command ${JSON.stringify(command)}. The commands are: ${COMMANDS.join(', ')}. Run "iqc help".`)
  }
  let folder = null
  if (command === 'help') {
    if (pos.length > 1) throw usageError('iqc help takes at most one command name.')
    folder = pos.length ? pos[0] : null
    return { command, topic: folder, folder: null, opts, help: true, version }
  }
  if (command !== null) {
    for (const k of Object.keys(opts)) {
      if (ALWAYS.includes(k) || OPTIONS[command].includes(k) || (k === 'ignore' && !opts.ignore.length)) continue
      const o = owners(k)
      throw usageError(`--${k} is an option of ${orList(o.map((c) => `iqc ${c}`))}, not of iqc ${command}.`)
    }
  }
  if (opts.ledger) {
    if (command !== 'audit' && opts.ledger.length > 1) throw usageError(`--ledger is given twice. Only iqc audit takes more than one ledger.`)
    if (command === 'audit') opts.ledgers = opts.ledger
    opts.ledger = opts.ledger[0]
  }
  let subjects = null, file = null
  if (command === 'review') {
    subjects = pos.splice(0)
  } else if (command === 'trace') {
    if (pos.length !== 1) throw usageError(`iqc trace takes one file${pos.length ? `, but got ${pos.length}` : ''}: iqc trace <file> [--search <folder>].`)
    file = cleanPathArg(pos.shift(), platform)
    if (file === '') throw usageError('The file is empty. Give the file to trace.')
  } else if ((command === 'record' || command === 'mcp') && pos.length) {
    throw usageError(`iqc ${command} takes no folder: give it with --root <folder> (the default is the current folder), not ${JSON.stringify(pos[0])}.`)
  }
  if (pos.length > 1) {
    throw usageError(`iqc ${command} takes one folder, but got ${pos.length}: ${pos.map((p) => JSON.stringify(p)).join(' ')}. A path with spaces needs quotes, for example "D:\\Instrument Data".`)
  }
  if (pos.length) folder = cleanPathArg(pos[0], platform)
  if (folder === '') throw usageError('The folder is empty. Give a folder, or leave it out to use the current one.')
  if ('interval' in opts) opts.interval = seconds('interval', opts.interval, { min: 0.05, max: 86400 })
  if ('settle' in opts) opts.settle = seconds('settle', opts.settle, { min: 0, max: 86400 })
  if ('station' in opts) {
    const why = stationProblem(opts.station)
    if (why) throw usageError(`--station ${JSON.stringify(opts.station)} cannot be used: ${why}. A station name is 1 to 64 characters, with no "|" and no control character.`)
  }
  if ('expect-head' in opts) opts['expect-head'] = opts['expect-head'].map(expectHead)
  if ('expect-key' in opts) opts['expect-key'] = opts['expect-key'].map((k) => keyId('expect-key', k, 'as iqc head and iqc status print it'))
  for (const k of ['station-key', 'reviewer-key']) if (k in opts) opts[k] = opts[k].map((v) => keyId(k, v, 'as iqc status prints it, or as an audit lists the keys it found'))
  for (const k of ['ignore', 'allow-changes']) for (const g of opts[k] || []) if (/[\u0000-\u001f]/.test(g)) throw usageError(`--${k} ${JSON.stringify(g)} holds a control character.`)
  if (command === 'record') {
    for (const k of ['actor', 'action']) if (!(k in opts)) throw usageError(`iqc record needs --${k}. For example: iqc record --actor analysis-agent --action "Normalized plate 07" --in plate-07.csv --out plate-07-normalized.csv`)
    if (!(opts.out || []).length) throw usageError('iqc record needs at least one --out <file>: the file (or files) the step wrote.')
  }
  if (command === 'review') {
    if (!('reviewer' in opts)) throw usageError('iqc review needs --reviewer <name>: your name or initials, as it goes in the record.')
    if (!('decision' in opts)) throw usageError('iqc review needs --decision approved, question or rejected.')
    if (!subjects.length) throw usageError('iqc review needs the records it signs off, as <ledger id>:<record number>, for example 78f00a005a55fdf7162daf82f89fab15:3 (iqc record and iqc audit --json print them).')
  }
  return { command, folder, file, subjects, opts, help, version }
}

return { COMMANDS, cleanPathArg, stationProblem, parseArgs }
})()

// ---------------------------------------------------------------------------------------------- agent/src/out.mjs
const __iqc_out = (() => {
// What the agent prints: short human lines on standard output, warnings and errors on standard error. Colors only on a
// terminal, and never with --no-color or NO_COLOR (https://no-color.org: set and not empty). --quiet prints only
// problems (warnings and errors).
const { clock } = __iqc_util

const SGR = { red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, gray: 90, bold: 1, dim: 2 }

function colorWanted(stream, { noColor = false, env = process.env } = {}) {
  if (noColor) return false
  if (typeof env.NO_COLOR === 'string' && env.NO_COLOR !== '') return false
  return !!(stream && stream.isTTY)
}

const _guarded = new WeakSet()
function guard(stream) {
  // a closed pipe (iqc watch | head) is not an error worth a crash
  if (stream && typeof stream.on === 'function' && !_guarded.has(stream)) {
    _guarded.add(stream)
    stream.on('error', (e) => { if (e && e.code !== 'EPIPE') throw e })
  }
}

class Out {
  constructor({ quiet = false, noColor = false, env = process.env, stdout = process.stdout, stderr = process.stderr, stamp = false } = {}) {
    this.quiet = quiet
    this.stdout = stdout
    this.stderr = stderr
    this.color = colorWanted(stdout, { noColor, env })
    this.ecolor = colorWanted(stderr, { noColor, env })
    this.stamp = stamp
    this.warnings = 0
    this.progressShown = false
    this.progressAt = 0
    guard(stdout)
    guard(stderr)
  }

  paint(name, s) { return this.color ? `\x1b[${SGR[name]}m${s}\x1b[0m` : s }
  epaint(name, s) { return this.ecolor ? `\x1b[${SGR[name]}m${s}\x1b[0m` : s }

  _out(s) { this.clearProgress(); this.stdout.write(s + '\n') }
  _err(s) { this.clearProgress(); this.stderr.write(s + '\n') }

  // a line of normal output (not with --quiet)
  print(s = '') { if (!this.quiet) this._out(s) }
  // output that is the point of the command (iqc head), printed even with --quiet
  result(s) { this._out(s) }
  // a detail on standard error (not with --quiet), for commands whose standard output is meant for a program
  note(s) { if (!this.quiet) this._err(s) }
  warn(s) {
    this.warnings++
    this._err(`${this.epaint('yellow', 'warning')}  ${s}`)
  }
  error(s) { this._err(`${this.epaint('red', 'error')}  ${s}`) }

  // one record or event: "sealed  QC/run-0914/injection-06.csv  1.2 MB  eb1690bc…"
  event(word, color, text, { problem = false } = {}) {
    const line = `${this.stamp ? this.paint('dim', clock()) + ' ' : ''}${this.paint(color, word.padEnd(9))}${text}`
    if (problem) this._err(line)
    else this.print(line)
  }

  // a progress line on a terminal's standard error, rewritten in place (at most 10 times a second)
  progress(s) {
    if (this.quiet || !this.stderr.isTTY) return
    const now = Date.now()
    if (now - this.progressAt < 100) return
    this.progressAt = now
    const cols = this.stderr.columns || 80
    this.stderr.write(`\r${s.length >= cols ? s.slice(0, cols - 2) + '…' : s}\x1b[K`)
    this.progressShown = true
  }

  clearProgress() {
    if (this.progressShown) { this.stderr.write('\r\x1b[K'); this.progressShown = false }
  }
}

return { colorWanted, Out }
})()

// ---------------------------------------------------------------------------------------------- agent/src/paths.mjs
const __iqc_paths = (() => {
// Where things are: the data folder, the ledger, its lock and README.txt, and how a file's path on disk becomes the
// path stored in the ledger (relative, "/" between segments, NFC, percent-encoded as core's encodePath says).
const { resolve, dirname, basename, join, sep, relative, isAbsolute } = __node_path
const { statSync, existsSync, lstatSync, realpathSync } = __node_fs
const { encodePath, isNeverDataPath, LEDGER_DIR, LEDGER_FILE } = __core
const { usageError } = __iqc_util

// The stored path of `abs` inside `root`, using the path module `p` (node:path, or path.win32 / path.posix in tests).
// Throws when abs is not inside root.
function relPathOf(root, abs, p = { relative, sep, isAbsolute }) {
  const rel = p.relative(root, abs)
  if (!rel || rel === '..' || rel.startsWith('..' + p.sep) || p.isAbsolute(rel)) throw new Error(`${abs} is not inside ${root}.`)
  return encodePath(rel.split(p.sep).join('/'))
}

// The stored path, null when abs is not inside root (or has no stored form).
function relPathOrNull(root, abs, p) {
  try { return relPathOf(root, abs, p) } catch { return null }
}

// How a stored path is shown to a person: "%" and "|" as themselves, control characters still as %XX.
const displayPath = (p) => p.replace(/%(25|7C)/g, (_, h) => (h === '25' ? '%' : '|'))

// The data folder: it must exist and be a folder. A folder that is itself an ImmutableQC folder (it holds the ledger)
// is refused with a hint: the data folder is the one around it.
function dataFolder(arg) {
  const root = resolve(arg == null ? '.' : arg)
  let st
  try { st = statSync(root) } catch (e) {
    throw usageError(e.code === 'ENOENT' ? `No folder at ${root}.` : `Cannot open the folder ${root} (${e.code || e.message}).`)
  }
  if (!st.isDirectory()) throw usageError(`${root} is a file, not a folder. Give the data folder (the folder that holds ImmutableQC).`)
  if (basename(root) === LEDGER_DIR && existsSync(join(root, LEDGER_FILE))) {
    throw usageError(`${root} is the ledger's own folder. Give the data folder around it instead: ${dirname(root)}`)
  }
  return root
}

// The ledger and the files beside it. Default: <root>/ImmutableQC/ledger.jsonl, agent.lock and README.txt. With
// --ledger the ledger may live anywhere (an existing folder means ledger.jsonl inside it); its lock is agent.lock
// beside it when the file is named ledger.jsonl, else <ledger>.lock.
function locate(root, ledgerOpt) {
  let ledgerPath = ledgerOpt ? resolve(ledgerOpt) : join(root, LEDGER_DIR, LEDGER_FILE)
  if (ledgerOpt) {
    try { if (statSync(ledgerPath).isDirectory()) ledgerPath = join(ledgerPath, LEDGER_FILE) } catch { /* not there yet */ }
  }
  const dir = dirname(ledgerPath)
  const isDefault = ledgerPath === join(root, LEDGER_DIR, LEDGER_FILE)
  const lockPath = basename(ledgerPath) === LEDGER_FILE ? join(dir, 'agent.lock') : ledgerPath + '.lock'
  // the agent's own files are never sealed: the root ImmutableQC folder (core skips it), and a ledger kept elsewhere
  // inside the data folder, with its lock and its temporary file
  const own = new Set()
  for (const f of [ledgerPath, lockPath]) {
    const p = relPathOrNull(root, f)
    if (p) own.add(p)
  }
  return { root, ledgerPath, dir, isDefault, lockPath, readmePath: join(dir, 'README.txt'), own, shown: shownPath(root, ledgerPath) }
}

// a path as short as it can be shown: relative to the data folder when inside it
function shownPath(root, abs) {
  const rel = relative(root, abs)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : abs
}

// A file an agent step names (iqc record, the MCP server): `p` resolved against `base` (the current folder for the
// command line, the root for the MCP server), refused unless it is a regular file inside `root`. Refused: a path that
// leaves the root ("..", or an absolute path elsewhere), a symbolic link (links are never followed), a file reached
// through a linked folder that leads outside the root, the ledger's own folder, and anything that is not a file.
// Returns {abs, rel (raw, "/" between segments), path (the stored form, core's encodePath)}.
function confinedFile(root, p, { base = root, what = 'file', own = new Set() } = {}) {
  if (typeof p !== 'string' || p === '') throw usageError(`The ${what} path is empty.`)
  if (/[\u0000]/.test(p)) throw usageError(`The ${what} path ${JSON.stringify(p)} holds a NUL character.`)
  const abs = resolve(base, p)
  const rel = relative(root, abs)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw usageError(`${JSON.stringify(p)} is outside the root ${root}: an agent step names only files under its root. Give a file inside it, or a wider --root.`)
  }
  let st
  try { st = lstatSync(abs) } catch (e) {
    throw usageError(e.code === 'ENOENT' ? `No ${what} at ${abs}.` : `Cannot look at the ${what} ${abs} (${e.code || e.message}).`)
  }
  if (st.isSymbolicLink()) throw usageError(`${JSON.stringify(p)} is a symbolic link: links are never followed. Name the file itself.`)
  if (!st.isFile()) throw usageError(`${JSON.stringify(p)} is not a file${st.isDirectory() ? ' (it is a folder)' : ''}.`)
  let real, realRoot
  try { real = realpathSync(abs); realRoot = realpathSync(root) } catch (e) { throw usageError(`Cannot resolve ${abs} (${e.code || e.message}).`) }
  const rr = relative(realRoot, real)
  if (!rr || rr === '..' || rr.startsWith('..' + sep) || isAbsolute(rr)) {
    throw usageError(`${JSON.stringify(p)} leads outside the root ${root} through a linked folder: links are never followed.`)
  }
  const raw = rel.split(sep).join('/')
  let path
  try { path = encodePath(raw) } catch (e) { throw usageError(`${JSON.stringify(p)} cannot be named in a record: ${e.message}`) }
  // core's one rule of what is never data (any ImmutableQC folder, any *.ledger.jsonl), and the agent's own files
  if (isNeverDataPath(path) || own.has(path)) throw usageError(`${JSON.stringify(p)} is one of the ledger's own files, not data.`)
  // an output in the folder of another ledger (a station's folder under the root) would be audited against that
  // ledger, not this agent's: the audit would report it missing
  if (what === 'output') {
    const segs = raw.split('/')
    for (let k = 1; k < segs.length; k++) {
      const dir = join(root, ...segs.slice(0, k))
      if (existsSync(join(dir, LEDGER_DIR, LEDGER_FILE))) {
        throw usageError(`${JSON.stringify(p)} is inside ${segs.slice(0, k).join('/')}, a folder that has its own ledger (${LEDGER_DIR}/${LEDGER_FILE}). An output belongs in the agent's own folder, not in another ledger's: write it under the root outside that folder, or give a --root of its own.`)
      }
    }
  }
  return { abs, rel: raw, path }
}

// iqc record and iqc mcp write to the ledger they open: refused when its folder or file is a symbolic link or a
// junction (the write would land somewhere else, signed for this ledger), or when the default folder resolves outside
// the root.
function refuseLinkedLedger(loc) {
  for (const f of loc.isDefault ? [loc.dir, loc.ledgerPath] : [loc.ledgerPath]) {
    let st = null
    try { st = lstatSync(f) } catch { /* not there yet */ }
    if (st && st.isSymbolicLink()) throw usageError(`${f} is a symbolic link or a junction: links are never followed, so nothing is written there. Use a real folder.`)
  }
  if (loc.isDefault) {
    try {
      const rr = relative(realpathSync(loc.root), realpathSync(loc.dir))
      if (rr === '..' || rr.startsWith('..' + sep) || isAbsolute(rr)) throw usageError(`${loc.dir} leads outside the root ${loc.root} through a linked folder: links are never followed, so nothing is written there.`)
    } catch (e) {
      if (e && e.exitCode !== undefined) throw e
      /* the folder is not there yet */
    }
  }
}

return { relPathOf, relPathOrNull, displayPath, dataFolder, locate, shownPath, confinedFile, refuseLinkedLedger }
})()

// ---------------------------------------------------------------------------------------------- agent/src/lock.mjs
const __iqc_lock = (() => {
// One agent per ledger. agent.lock holds the agent's process id, computer name and start time; it is created with
// exclusive create, so two agents cannot both make it. A second agent on the same ledger refuses; a lock whose process
// is gone (on this computer) is taken over with a warning; a lock from another computer is left alone (its process
// cannot be checked from here). The lock is removed on exit.
const { hostname } = __node_os
const { openSync, writeSync, fsyncSync, closeSync, readFileSync, unlinkSync, statSync } = __node_fs
const { AGENT, UserError, whenUTC } = __iqc_util

function readLock(file) {
  let raw, st
  try {
    raw = readFileSync(file, 'utf8')
    st = statSync(file)
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw new UserError(`Cannot read the lock file ${file} (${e.code || e.message}).`)
  }
  let info = null
  try {
    const o = JSON.parse(raw)
    if (o && Number.isSafeInteger(o.pid) && o.pid > 0) info = o
  } catch { /* unreadable */ }
  return { raw, info, ageMs: Date.now() - st.mtimeMs }
}

// for the read-only commands: a lock that cannot be read is treated as no lock
function peekLock(file) {
  try { return readLock(file) } catch { return null }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

const sameHost = (h) => typeof h === 'string' && h.toLowerCase() === hostname().toLowerCase()

// 'none' | 'live' | 'stale' | 'other-host' | 'young' (being written) | 'unreadable'
function lockState(lock) {
  if (!lock) return 'none'
  const i = lock.info
  if (!i) return lock.ageMs < 10000 ? 'young' : 'unreadable'
  if (i.host !== undefined && !sameHost(i.host)) return 'other-host'
  if (i.pid === process.pid) return 'stale'
  return pidAlive(i.pid) ? 'live' : 'stale'
}

const describeLock = (i) => `pid ${i.pid}${i.host ? ` on ${i.host}` : ''}${i.command ? `, iqc ${i.command}` : ''}, started ${whenUTC(i.startedAt)}`

function acquireLock(file, { command, out }) {
  const info = { pid: process.pid, host: hostname(), startedAt: new Date().toISOString(), command, agent: AGENT }
  const text = JSON.stringify(info) + '\n'
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fd = openSync(file, 'wx')
      try {
        writeSync(fd, text)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      return makeHandle(file, info)
    } catch (e) {
      if (e.code !== 'EEXIST') throw new UserError(`Cannot create the lock file ${file} (${e.code || e.message}).`)
    }
    const cur = readLock(file)
    const state = lockState(cur)
    if (state === 'none') continue
    if (state === 'live') {
      throw new UserError(`Another agent is already sealing this ledger (${describeLock(cur.info)}). Only one agent may write to a ledger. Stop that one first; iqc status shows it.`)
    }
    if (state === 'other-host') {
      throw new UserError(`An agent on another computer holds this ledger's lock (${describeLock(cur.info)}). If no agent runs there any more, delete ${file} and try again.`)
    }
    if (state === 'young') throw new UserError(`Another agent is starting on this ledger right now (its lock file ${file} is being written). Try again in a few seconds.`)
    // stale or unreadable: take it over, unless it changed since it was read
    const again = readLock(file)
    if (!again || again.raw !== cur.raw) continue
    try { unlinkSync(file) } catch (e) { if (e.code !== 'ENOENT') throw new UserError(`Cannot remove the stale lock file ${file} (${e.code || e.message}).`) }
    out.warn(state === 'stale'
      ? `Took over a stale lock: the agent that held it (${describeLock(cur.info)}) is no longer running. If it was watching, it stopped without a stop record; an audit shows that as a note.`
      : `Took over an unreadable lock file (${file}).`)
  }
  throw new UserError(`Cannot take the lock ${file}: other agents keep taking it.`)
}

function makeHandle(file, info) {
  let released = false
  const release = () => {
    if (released) return
    released = true
    try {
      const cur = readLock(file)
      if (cur && cur.info && cur.info.pid === info.pid && cur.info.startedAt === info.startedAt) unlinkSync(file)
    } catch { /* gone already */ }
  }
  // a crash or process.exit still removes it
  process.once('exit', release)
  return { file, info, release: () => { process.removeListener('exit', release); release() } }
}

return { readLock, peekLock, pidAlive, lockState, describeLock, acquireLock }
})()

// ---------------------------------------------------------------------------------------------- agent/src/keys.mjs
const __iqc_keys = (() => {
// The signing key. First use creates an ECDSA P-256 key and saves its private part as a JWK file in
// ~/.immutableqc/keys/<keyId>.jwk (the folder 0700, the file 0600 where the system has modes; created with exclusive
// create, so an existing file is never overwritten). Later runs load the key named by the ledger header's keyId, or
// the file given with --key, and refuse when it is missing or is not the ledger's key.
const { homedir } = __node_os
const { join, resolve, dirname } = __node_path
const { mkdirSync, chmodSync, openSync, writeSync, fsyncSync, closeSync, readFileSync, statSync } = __node_fs
const { generateKeyPair, publicKeyHex, keyIdOf, exportPrivateJwk, importPrivateJwk, publicKeyHexOfJwk, keyMatches } = __core
const { UserError } = __iqc_util

const keysDir = () => join(homedir(), '.immutableqc', 'keys')
const keyFileOf = (keyId) => join(keysDir(), `${keyId}.jwk`)

async function createKey() {
  const pair = await generateKeyPair({ extractable: true })
  const pub = await publicKeyHex(pair.publicKey)
  const keyId = keyIdOf(pub)
  const { kty, crv, x, y, d } = await exportPrivateJwk(pair.privateKey)
  const dir = keysDir()
  const file = join(dir, `${keyId}.jwk`)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const f of [dirname(dir), dir]) try { chmodSync(f, 0o700) } catch { /* a system without modes */ }
    const fd = openSync(file, 'wx', 0o600)
    try {
      writeSync(fd, JSON.stringify({ kty, crv, x, y, d, kid: keyId }, null, 2) + '\n')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try { chmodSync(file, 0o600) } catch { /* a system without modes */ }
  } catch (e) {
    throw new UserError(`Could not save the new signing key to ${file} (${e.code || e.message}). Nothing was written to the ledger.`)
  }
  return { privateKey: await importPrivateJwk({ kty, crv, x, y, d }), publicKeyHex: pub, keyId, file, created: true }
}

// Loads the key for a ledger whose header is `header` (or, for a new ledger, the --key file alone).
async function loadKey({ header = null, keyOpt = null, out = null } = {}) {
  const file = keyOpt ? resolve(keyOpt) : keyFileOf(header.keyId)
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT' && !keyOpt) {
      throw new UserError(`This ledger's signing key (key id ${header.keyId}) is not on this computer: there is no ${header.keyId}.jwk in ${keysDir()}. ` +
        'Copy the key file there from the computer that started this ledger, or give it with --key <file>. Nothing was written. (An audit needs no key: iqc audit.)')
    }
    throw new UserError(e.code === 'ENOENT' ? `No key file at ${file}. Nothing was written.` : `Cannot read the key file ${file} (${e.code || e.message}). Nothing was written.`)
  }
  let jwk, pub
  try {
    jwk = JSON.parse(text)
    pub = publicKeyHexOfJwk(jwk)
  } catch {
    throw new UserError(`${file} is not a signing key file (a P-256 private key in JWK form). Nothing was written.`)
  }
  if (header && pub !== header.publicKey) {
    throw new UserError(`The key in ${file} (key id ${keyIdOf(pub)}) is not this ledger's key (key id ${header.keyId}): records signed with it would not verify. Nothing was written.`)
  }
  let privateKey
  try {
    privateKey = await importPrivateJwk(jwk)
  } catch {
    throw new UserError(`${file} does not hold a usable private key. Nothing was written.`)
  }
  if (!(await keyMatches(privateKey, pub))) throw new UserError(`The private part of ${file} does not belong to its public key. Nothing was written.`)
  if (out && process.platform !== 'win32') {
    try {
      if (statSync(file).mode & 0o077) out.warn(`The key file ${file} can be read by other users of this computer; only its owner should (chmod 600).`)
    } catch { /* checked above */ }
  }
  return { privateKey, publicKeyHex: pub, keyId: keyIdOf(pub), file, created: false }
}

return { keysDir, keyFileOf, createKey, loadKey }
})()

// ---------------------------------------------------------------------------------------------- agent/src/ledger.mjs
const __iqc_ledger = (() => {
// The ledger file: read and verify it whole before anything is appended (a broken ledger is never extended and never
// repaired), create it, and append records. Each record is one write of one complete line to the file opened for
// append, then fsync. The verified state stays in memory and is brought up to date as records are appended
// (core's extendVerified), so a poll never verifies the whole ledger again; before each append the file's size and
// modification time are compared with what the agent last wrote, and only a ledger changed by something else is read
// and verified again.
const { readFileSync, openSync, writeSync, fsyncSync, closeSync, statSync, ftruncateSync, renameSync, unlinkSync, existsSync, mkdirSync } = __node_fs
const { dirname } = __node_path
const { verifyLedger, extendVerified, createHeader, createRecords, serializeLine, formatCount, formatPinLine } = __core
const { AGENT, UserError, EXIT_USAGE } = __iqc_util

const README_TEXT = `Immutable QC: the sealed record of this data folder
====================================================

This folder (ImmutableQC) is kept by the Immutable QC agent (iqc), which seals
every file in the data folder around it: the folder that holds this one.

  ledger.jsonl  One record per line. Each record holds a file's SHA-256
                fingerprint, size and the time the agent read it, signed and
                linked to the record before it.
  README.txt    This note.
  agent.lock    Present only while an agent is sealing the folder.

Do not edit, rename, move or delete this folder or anything in it. Any edit to
the ledger shows in an audit, and deleting it loses the record of every file.
Back it up, or copy it, together with the data folder.

How to audit (check every file against its seal):

  In a browser: open https://immutableqc.com/app/ and drop the data folder
  (the folder that holds this ImmutableQC folder) on the page. Your browser
  reads every file; nothing is uploaded.

  On the command line, with Node.js 22 or later and iqc.mjs (from
  https://immutableqc.com):

      node iqc.mjs audit "<the data folder>"

  Exit code 0 means every file matches its seal and the ledger is intact.
  iqc audit --report audit.html writes a report you can print or keep.
`

function ensureDir(dir) {
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    throw new UserError(`Cannot create the folder ${dir} for the ledger (${e.code || e.message}).`)
  }
}

// README.txt beside the ledger, unless one is there already (it is never overwritten)
function ensureReadme(file, text = README_TEXT) {
  try {
    const fd = openSync(file, 'wx')
    try { writeSync(fd, text) } finally { closeSync(fd) }
    return true
  } catch {
    return false
  }
}

// Reads and verifies the whole ledger. A missing or unreadable ledger is an error with exit code 2 (a read error);
// a ledger that does not verify comes back with its problems, for the caller to refuse or report.
async function readLedger(file, { missingOk = false, onProgress } = {}) {
  let bytes, st
  try {
    // read, then stat: the size and time kept as the baseline are never older than the bytes verified
    bytes = readFileSync(file)
    st = statSync(file)
  } catch (e) {
    if (e.code === 'ENOENT' && missingOk) return null
    if (e.code === 'ENOENT') throw new UserError(`No ledger at ${file}. Seal the folder first (iqc seal or iqc watch), or give the ledger with --ledger <file>.`, EXIT_USAGE)
    throw new UserError(`Cannot read the ledger ${file} (${e.code || e.message}).`, EXIT_USAGE)
  }
  const verified = await verifyLedger(bytes, { onProgress })
  return { verified, bytes: bytes.length, stat: { size: st.size, mtimeMs: st.mtimeMs } }
}

// For the read-only commands (audit, head, status): while an agent appends, a reader may catch the last line half
// written (a record is one write, but a read is not atomic with it on every file system or share). When the only
// problem is a last line without its newline and agentRunning() says an agent holds the lock, read again a few times.
async function readLedgerSettled(file, { agentRunning = () => false, onProgress, missingOk = false, tries = 5, delayMs = 200 } = {}) {
  for (let i = 0; ; i++) {
    const r = await readLedger(file, { onProgress, missingOk })
    if (!r) return r
    const p = r.verified.problems
    const tail = p.length > 0 && p.every((x) => (x.code === 'truncated' || x.code === 'no-newline') && x.line === r.verified.recordCount + 1)
    if (!tail || i >= tries - 1 || !agentRunning()) return r
    await new Promise((resolve) => setTimeout(resolve, delayMs))
  }
}

// The refusal for a ledger with problems: the first few, and where to see all of them.
function brokenMessage(verified, file, { doing = 'Nothing was written to it' } = {}) {
  const p = verified.problems
  const list = p.slice(0, 3).map((x) => `  ${x.message}`).join('\n')
  return `The ledger ${file} does not verify: ${p.length === 1 ? 'it has 1 problem' : `it has ${formatCount(p.length)} problems`}.\n${list}${p.length > 3 ? `\n  …and ${formatCount(p.length - 3)} more.` : ''}\n` +
    `${doing}: a broken ledger is never extended or repaired. Run iqc audit to see every problem and what it means.`
}

function writeAll(fd, buf) {
  let off = 0
  while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off)
}

// Creates a new ledger holding only its header: written to a temporary file, flushed, then renamed into place, so a
// crash never leaves a half-written ledger. The caller holds the lock.
async function createLedger(file, { key, station }) {
  const header = await createHeader({ station, privateKey: key.privateKey, publicKeyHex: key.publicKeyHex, agent: AGENT })
  const text = serializeLine(header)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    const fd = openSync(tmp, 'wx')
    try {
      writeAll(fd, Buffer.from(text, 'utf8'))
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (existsSync(file)) throw new UserError(`A ledger appeared at ${file} while this one was being made. Nothing was written.`)
    renameSync(tmp, file)
  } catch (e) {
    try { unlinkSync(tmp) } catch { /* not there */ }
    if (e instanceof UserError) throw e
    throw new UserError(`Cannot create the ledger ${file} (${e.code || e.message}).`)
  }
  syncDir(dirname(file))
  const verified = await verifyLedger(text)
  if (!verified.ok) throw new Error('The new ledger does not verify.')
  const st = statSync(file)
  return { verified, header, stat: { size: st.size, mtimeMs: st.mtimeMs } }
}

function syncDir(dir) {
  // makes the new name durable where the system allows it (not on Windows)
  try {
    const fd = openSync(dir, 'r')
    try { fsyncSync(fd) } finally { closeSync(fd) }
  } catch { /* not supported here */ }
}

// --pin-file: one line `immutableqc-head <ledgerId> <n>:<h> <time>` (core's formatPinLine) appended to a file kept
// somewhere else (another drive, a share, a synced folder) after each batch of records, so a later audit with
// --pin-file shows a ledger rewritten or restarted since. A pin that cannot be written is a warning (once per kind of
// error until one is written again): sealing goes on.
class PinFile {
  constructor(file, { out } = {}) {
    this.file = file
    this.out = out
    this.failed = null
    this.written = 0
  }

  pin(ledgerId, head) {
    const line = formatPinLine(ledgerId, head, new Date().toISOString()) + '\n'
    let fd
    try {
      fd = openSync(this.file, 'a')
      try { writeAll(fd, Buffer.from(line, 'utf8')); fsyncSync(fd) } finally { closeSync(fd) }
      this.failed = null
      this.written++
      return true
    } catch (e) {
      const code = e.code || e.message
      if (this.failed !== code && this.out) this.out.warn(`Cannot append the head to the pin file ${this.file} (${code}). Sealing goes on; the pin file misses this head (record ${head.n}).`)
      this.failed = code
      return false
    }
  }
}

class Appender {
  constructor(file, verified, stat, { out, pin = null } = {}) {
    this.file = file
    this.v = verified
    this.size = stat.size
    this.mtimeMs = stat.mtimeMs
    this.out = out
    this.pinFile = pin
  }

  // Before planning and appending: if the ledger is not as the agent left it, read and verify it again. A ledger that
  // still verifies and still holds the agent's head (touched, or grown by another program) is taken as it is now; any
  // other change stops the agent without writing.
  async sync() {
    let st
    try { st = statSync(this.file) } catch (e) {
      throw new UserError(`The ledger ${this.file} is gone or cannot be read (${e.code || e.message}). Stopped without writing.`)
    }
    if (st.size === this.size && st.mtimeMs === this.mtimeMs) return false
    const r = await readLedger(this.file)
    const v = r.verified
    if (!v.ok) throw new UserError(brokenMessage(v, this.file, { doing: 'The ledger was changed on disk by something other than this agent, and it no longer verifies. Stopped without writing' }))
    const head = this.v.head
    const holds = head.n === 0 ? v.header.g === this.v.header.g : v.recordCount >= head.n && v.records[head.n - 1].h === head.h
    if (!holds) throw new UserError(`The ledger ${this.file} was replaced on disk by a different ledger while this agent was running. Stopped without writing. Run iqc audit.`)
    if (v.recordCount > head.n && this.out) this.out.warn(`The ledger grew on disk while this agent held its lock (${formatCount(v.recordCount - head.n)} records added by another program). They verify; carrying on from record ${v.recordCount}.`)
    this.v = v
    this.size = r.stat.size
    this.mtimeMs = r.stat.mtimeMs
    return true
  }

  // Signs the items after the head and appends them, one write and one fsync per record. A failed write is cut back
  // to the last complete record, so the ledger never keeps a partial line written by this agent.
  async append(items, privateKey) {
    if (!items.length) return []
    const records = await createRecords({ head: this.v.head, items, privateKey })
    let fd
    try {
      fd = openSync(this.file, 'a')
    } catch (e) {
      throw new UserError(`Cannot open the ledger ${this.file} to append (${e.code || e.message}). Nothing was written.`)
    }
    const done = []
    try {
      for (const rec of records) {
        const buf = Buffer.from(serializeLine(rec), 'utf8')
        const before = this.size
        try {
          writeAll(fd, buf)
          fsyncSync(fd)
        } catch (e) {
          try { ftruncateSync(fd, before); fsyncSync(fd) } catch { /* nothing more to do */ }
          throw new UserError(`Cannot write to the ledger ${this.file} (${e.code || e.message}). Stopped; the ledger ends at record ${this.v.head.n}, its last complete record.`)
        }
        this.size += buf.length
        extendVerified(this.v, [rec])
        done.push(rec)
      }
    } finally {
      try { closeSync(fd) } catch { /* closed */ }
      try { const st = statSync(this.file); this.size = st.size; this.mtimeMs = st.mtimeMs } catch { /* checked on the next sync */ }
      if (this.pinFile && done.length) this.pinFile.pin(this.v.header.ledgerId, this.v.head)
    }
    return done
  }
}

return { README_TEXT, ensureDir, ensureReadme, readLedger, readLedgerSettled, brokenMessage, createLedger, PinFile, Appender }
})()

// ---------------------------------------------------------------------------------------------- agent/src/scan.mjs
const __iqc_scan = (() => {
// Reading the data folder: a walk with lstat (symbolic links are skipped, never followed; only regular files count),
// and a streaming SHA-256 of one file (node's createHash, 1 MiB at a time, so a file of any size never has to fit in
// memory).
const { readdir, lstat, open } = __node_fs_promises
const { readdirSync, lstatSync } = __node_fs
const { join } = __node_path
const { createHash } = __node_crypto
const { encodePath, ignoreMatcher, isNeverDataPath } = __core

// Errors that mean "not now": the file is open in another program (Windows locks), or briefly not readable. They are
// retried on the next poll.
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'ETXTBSY', 'EMFILE', 'ENFILE', 'UNKNOWN'])

class Stopped extends Error {}

const yieldNow = () => new Promise((resolve) => setImmediate(resolve))

// Walks root. skip(path, isDir) -> true leaves a path out (a skipped folder is not entered). A walk runs every poll,
// so it is made cheap: on a local disk it lists and looks at each folder with synchronous calls (several times less
// work than one promise per file), and yields between folders so a stop request is never kept waiting long; when a
// folder's lookups are slow (a network share, where each one is a round trip), `state.async` is set and this walk and
// the next ones look at up to 64 files at once instead. Pass the same `state` object to every walk of a folder. Returns
//   files:        Map path -> {abs, size, mtimeMs, ctimeMs}   (regular files; path is the stored, encoded form)
//   unreadable:   Set of folder paths that could not be listed (what is inside them is unknown, not removed)
//   unreadableFiles: Set of file paths that could not be looked at (present, unknown)
//   ambiguous:    Map path -> [raw names]: two names on disk with the same stored path (the same name in NFC and NFD)
//   symlinks:     [path]   badNames: [raw]
// Throws when root itself cannot be listed.
async function walk(root, { skip = () => false, state = {} } = {}) {
  // every 30th walk tries the synchronous way again (a share may have come back to a local disk's speed, or the slow
  // walk was a cold cache)
  state.walks = (state.walks || 0) + 1
  if (state.async && state.walks % 30 === 0) state.async = false
  const files = new Map(), unreadable = new Set(), unreadableFiles = new Set(), ambiguous = new Map(), symlinks = [], badNames = []
  const raws = new Map()
  const stack = [{ abs: root, rel: '' }]
  let first = true
  while (stack.length) {
    const { abs, rel } = stack.pop()
    let entries
    try {
      entries = state.async ? await readdir(abs, { withFileTypes: true }) : readdirSync(abs, { withFileTypes: true })
    } catch (e) {
      if (first) throw e
      if (e.code === 'ENOENT') continue
      unreadable.add(rel)
      continue
    }
    first = false
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const todo = []
    for (const ent of entries) {
      const raw = rel ? `${rel}/${ent.name}` : ent.name
      let p
      try { p = encodePath(raw) } catch { badNames.push(raw); continue }
      if (isNeverDataPath(p)) continue // core's one rule of what is never data: any ImmutableQC folder, any *.ledger.jsonl
      todo.push({ ent, raw, p, abs: join(abs, ent.name) })
    }
    for (let i = 0; i < todo.length; i += 64) {
      const chunk = todo.slice(i, i + 64)
      let stats
      if (state.async) stats = await Promise.all(chunk.map((t) => lstat(t.abs).then((s) => s, (e) => e)))
      else {
        const t0 = performance.now()
        stats = chunk.map((t) => { try { return lstatSync(t.abs) } catch (e) { return e } })
        if (chunk.length >= 8 && (performance.now() - t0) / chunk.length > 0.25) state.async = true
      }
      chunk.forEach((t, k) => {
        const s = stats[k]
        if (s instanceof Error) {
          if (s.code === 'ENOENT') return
          if (t.ent.isDirectory()) { if (!skip(t.p, true)) unreadable.add(t.p) } else if (!skip(t.p, false)) unreadableFiles.add(t.p)
          return
        }
        if (s.isSymbolicLink()) { if (!skip(t.p, false)) symlinks.push(t.p); return }
        if (s.isDirectory()) { if (!skip(t.p, true)) stack.push({ abs: t.abs, rel: t.raw }); return }
        if (!s.isFile() || skip(t.p, false)) return
        if (files.has(t.p) || ambiguous.has(t.p)) {
          const names = ambiguous.get(t.p) || [raws.get(t.p)]
          names.push(t.raw)
          ambiguous.set(t.p, names)
          files.delete(t.p)
          return
        }
        raws.set(t.p, t.raw)
        files.set(t.p, { abs: t.abs, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs })
      })
    }
    if (!state.async) await yieldNow()
  }
  return { files, unreadable, unreadableFiles, ambiguous, symlinks, badNames }
}

// Whether a sealed path that the walk did not find is really gone, or only out of sight (inside a folder that could
// not be listed, present but unreadable, or one of two names that share its stored path).
function outOfSight(w, p) {
  if (w.unreadableFiles.has(p) || w.ambiguous.has(p)) return true
  for (const d of w.unreadable) if (d === '' || p.startsWith(d + '/')) return true
  return false
}

// The skip rule for a walk: the ignore patterns (core's matcher: the default ignores plus --ignore), and the agent's
// own files when the ledger is kept inside the data folder somewhere else than ImmutableQC/ (and core's never-data paths).
function skipper(ignore, own = new Set()) {
  const ig = ignoreMatcher(ignore)
  const seen = new Map()
  return (p) => {
    let v = seen.get(p)
    if (v === undefined) {
      v = own.has(p) || isNeverDataPath(p) || ig(p)
      if (seen.size > 1000000) seen.clear()
      seen.set(p, v)
    }
    return v
  }
}

const BUF = 1 << 20

// Streams the file through SHA-256. Returns {sha256, bytes, before, after, observedAt}: the stats taken when the file
// was opened and when it was read to the end (the caller compares them to see whether it changed while being read),
// and the time reading finished. stop() -> true aborts with Stopped.
async function hashFile(abs, { stop = () => false, buf } = {}) {
  const fh = await open(abs, 'r')
  try {
    const before = await fh.stat()
    const h = createHash('sha256')
    const b = buf || Buffer.allocUnsafe(BUF)
    let bytes = 0
    for (;;) {
      if (stop()) throw new Stopped('stopped')
      const { bytesRead } = await fh.read(b, 0, b.length, null)
      if (!bytesRead) break
      h.update(b.subarray(0, bytesRead))
      bytes += bytesRead
    }
    const after = await fh.stat()
    return { sha256: h.digest('hex'), bytes, before, after, observedAt: new Date().toISOString() }
  } finally {
    await fh.close()
  }
}

// whether a stat still describes the file as it was seen
const sameStat = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && (a.ctimeMs == null || b.ctimeMs == null || a.ctimeMs === b.ctimeMs)

return { BUSY, Stopped, walk, outOfSight, skipper, hashFile, sameStat }
})()

// ---------------------------------------------------------------------------------------------- agent/src/session.mjs
const __iqc_session = (() => {
// iqc watch and iqc seal: open (or start) the ledger, then seal what changed.
//
// A file is a candidate when its size or modification time differs from what was last sealed (the record's bytes and
// ctx.modifiedAt) or last seen by this agent. A candidate is read once its size and times have not changed for
// --settle seconds, and only if it can be opened (a busy or locked file is retried on the next poll; after a minute
// the agent warns once). If it changed while being read, it waits again. Its SHA-256 goes to core's planSeal with
// the rest of the folder, which decides what to seal and with which event (a touched file with the same bytes is
// not sealed again), so the agent and the app follow one rule.
//
// Events: the files found at the start of a session (a watch's first pass, or a seal) get the first-scan events
// (existing) on a ledger's first scan, else the -unwatched ones; files seen while a watch runs get added, changed and
// removed. A file missing at the start is recorded removed at once (its removal is a past fact); during a watch a
// file must stay missing for --settle seconds first (a program that saves by deleting and renaming does not make a
// removal). A seal handles the files present when it starts, then exits; it waits for files that are being written
// or are locked as long as other files make progress, and at most a minute without progress.
const { hostname } = __node_os
const { existsSync, statSync } = __node_fs
const { resolve, dirname } = __node_path
const { isFirstScan, planSeal, formatBytes, formatHead, formatDuration, formatCount } = __core
const { AGENT, UserError, EXIT_OK, EXIT_FAIL, EXIT_USAGE, Wake, sleep, pool, isoOf, plural } = __iqc_util
const { dataFolder, locate, displayPath, relPathOrNull } = __iqc_paths
const { acquireLock } = __iqc_lock
const { createKey, loadKey } = __iqc_keys
const { readLedger, brokenMessage, createLedger, ensureDir, ensureReadme, Appender, PinFile } = __iqc_ledger
const { walk, outOfSight, skipper, hashFile, sameStat, BUSY, Stopped } = __iqc_scan
const { stationProblem } = __iqc_args

const MINUTE = 60000
const HASHERS = 4
// The default settle time: 10 s, because the Windows SMB client caches file information (size, times) for 10 s by
// default, and instrument software often writes a file in bursts. --settle changes it.
const DEFAULT_SETTLE_S = 10

// --pin-file <path>: its folder must exist. A pin file inside the data folder is one of the agent's own files (never
// sealed). Returns a PinFile, or null without the option.
function pinFileFor(opts, out, loc = null) {
  if (!opts['pin-file']) return null
  const file = resolve(opts['pin-file'])
  let st = null
  try { st = statSync(file) } catch { /* not there yet */ }
  if (st && !st.isFile()) throw new UserError(`--pin-file ${file} is not a file.`, EXIT_USAGE)
  try { if (!statSync(dirname(file)).isDirectory()) throw new Error('not a folder') } catch {
    throw new UserError(`The folder of the pin file ${file} does not exist. Give a file in an existing folder (another drive or a share, so the pin is kept apart from the ledger).`, EXIT_USAGE)
  }
  if (loc) {
    const p = relPathOrNull(loc.root, file)
    if (p) loc.own.add(p)
  }
  return new PinFile(file, { out })
}

// Opens the ledger for writing: verifies an existing one whole (and refuses a broken one), or starts a new one with
// a new key (or the --key file). Returns {appender, key, station, created}. A missing ledger whose folder was set up
// before (README.txt is written only once a ledger exists) is not replaced silently: it may have been moved or deleted.
//
// role is what the command writes: 'seal' (file records: watch, seal), 'step' (agent steps: record, mcp) or 'review'.
// One ledger holds one role: an agent never writes into an instrument's ledger (a measured value stays told apart from
// a derived one), and a station never seals into an agent's.
function wrongRole(v, role) {
  const k = v.kinds || {}
  const station = (v.header && v.header.station) || 'a station'
  const files = !!(k.file || k['file-removed'] || (v.sessions || []).length)
  const steps = !!(k.step || (v.mcpSessions || []).length), reviews = !!k.review
  if (role === 'step' && files) return `This ledger belongs to station ${station}: it holds file records, and an agent's steps do not go in a station's ledger. Run iqc record (or iqc mcp) with --root at the agent's own folder, or give the agent its own --ledger.`
  if (role === 'review' && (files || steps)) return `This ledger holds ${files ? 'file records' : 'agent steps'} (station ${station}): a reviewer's sign-off goes in the reviewer's own ledger. Give --ledger a file of your own (the default is ./<reviewer>.ledger.jsonl).`
  if (role === 'seal' && (steps || reviews)) return `This ledger holds ${steps ? 'agent steps' : 'reviews'} (station ${station}): files are sealed in a station's own ledger, not in an agent's or a reviewer's. Give iqc a --ledger of its own, or seal the folder around it.`
  return null
}

async function openForWriting(loc, opts, out, { pin = null, role = null } = {}) {
  const r = await readLedger(loc.ledgerPath, { missingOk: true })
  if (!r && loc.isDefault && existsSync(loc.readmePath)) {
    throw new UserError(`There is no ledger at ${loc.ledgerPath}, but its folder was set up before (its README.txt is there): the ledger may have been moved, renamed or deleted. Nothing was written. ` +
      `Put the ledger back; or, to start a new ledger for this folder, delete ${loc.readmePath} and run again.`)
  }
  if (r) {
    if (!r.verified.ok) throw new UserError(brokenMessage(r.verified, loc.ledgerPath))
    const wrong = role ? wrongRole(r.verified, role) : null
    if (wrong) throw new UserError(`${loc.ledgerPath}: ${wrong} Nothing was written.`)
    const key = await loadKey({ header: r.verified.header, keyOpt: opts.key, out })
    const station = opts.station || r.verified.header.station
    return { appender: new Appender(loc.ledgerPath, r.verified, r.stat, { out, pin }), key, station, created: false }
  }
  let station = opts.station
  if (!station) {
    station = hostname()
    const why = stationProblem(station)
    if (why) throw new UserError(`This computer's name (${JSON.stringify(station)}) cannot be the station name: ${why}. Give one with --station <name>.`)
  }
  const key = opts.key ? await loadKey({ keyOpt: opts.key, out }) : await createKey()
  const made = await createLedger(loc.ledgerPath, { key, station })
  return { appender: new Appender(loc.ledgerPath, made.verified, made.stat, { out, pin }), key, station, created: true }
}

async function runSession(kind, { folder, opts, out, signals = process }) {
  const root = dataFolder(folder)
  const loc = locate(root, opts.ledger)
  const pin = pinFileFor(opts, out, loc)
  ensureDir(loc.dir)
  const lock = acquireLock(loc.lockPath, { command: kind, out })
  try {
    const open = await openForWriting(loc, opts, out, { pin, role: 'seal' })
    if (loc.isDefault) ensureReadme(loc.readmePath)
    const s = new Session(kind, { root, loc, opts, out, ...open, signals })
    return await s.run()
  } finally {
    lock.release()
  }
}

class Session {
  constructor(kind, { root, loc, opts, out, appender, key, station, created, signals }) {
    Object.assign(this, { kind, root, loc, opts, out, appender, key, station, created, signals })
    this.settleMs = Math.round((opts.settle ?? DEFAULT_SETTLE_S) * 1000)
    this.intervalMs = Math.round((opts.interval ?? 2) * 1000)
    this.ignore = opts.ignore || []
    this.skip = skipper(this.ignore, loc.own)
    this.known = new Map() // path -> {size, mtimeMs, ctimeMs?, floor?}: what was last sealed or last read
    this.pending = new Map() // path -> candidate {abs, size, mtimeMs, ctimeMs, since, firstAt, startup, busySince, busyCode, warned}
    this.absent = new Map() // path -> since when a sealed file has been missing (watch)
    this.warnedOnce = new Set()
    this.stopping = false
    this.wake = new Wake()
    this.count = { sealed: 0, changed: 0, removed: 0, unchanged: 0 }
    this.buffers = Array.from({ length: HASHERS }, () => Buffer.allocUnsafe(1 << 20))
    this.rootDown = false
    this.walkState = {}
    // what the ledger says was last sealed: a file whose size and modification time still match is not read again
    for (const e of this.v.files.values()) {
      const l = e.latest
      if (l.kind === 'file' && typeof l.modifiedAt === 'string' && Number.isFinite(Date.parse(l.modifiedAt))) {
        this.known.set(e.path, { size: Number(l.bytes), floor: Date.parse(l.modifiedAt) })
      }
    }
  }

  get v() { return this.appender.v }

  async run() {
    const { out } = this
    const startedAt = Date.now()
    if (this.created) {
      const h = this.v.header
      out.print(`New ledger ${this.loc.shown} (ledger id ${h.ledgerId}, station ${h.station}).`)
      if (this.key.created) {
        out.print(`New signing key ${this.key.keyId}, saved to ${this.key.file}`)
        out.print('  Keep a backup of that file: it is needed to add records to this ledger (never to audit it).')
      }
    }
    const stopOn = ['SIGINT', 'SIGTERM', ...(process.platform === 'win32' ? ['SIGBREAK', 'SIGHUP'] : ['SIGHUP'])]
    let signalled = 0
    const onSignal = () => {
      signalled++
      if (signalled > 1) {
        out.error('Stopped at once (second signal). The ledger is complete up to its last record; the next start records the missing stop as a note.')
        process.exit(130)
      }
      this.stop()
    }
    for (const s of stopOn) this.signals.on(s, onSignal)
    try {
      if (this.kind === 'watch') return await this.watch(startedAt)
      return await this.sealOnce(startedAt)
    } finally {
      for (const s of stopOn) this.signals.removeListener(s, onSignal)
    }
  }

  stop() {
    this.stopping = true
    this.wake.fire()
  }

  async session(event) {
    await this.appender.sync()
    const at = new Date().toISOString()
    await this.appender.append([{ kind: 'session', f: { station: this.station, event, at, agent: AGENT } }], this.key.privateKey)
  }

  async watch(startedAt) {
    const { out } = this
    await this.session('watch-started')
    const startup = isFirstScan(this.v) ? 'first' : 'unwatched'
    out.print(`Watching ${this.root}`)
    out.print(`  ledger ${this.loc.shown}, ${plural(this.v.recordCount, 'record', 'records')}, station ${this.station}, key id ${this.key.keyId}`)
    out.print(`  every ${this.intervalMs / 1000} s; a file is sealed once it has not changed for ${this.settleMs / 1000} s. Press Ctrl+C to stop.`)
    if (this.appender.pinFile) out.print(`  after each batch of records, the head is appended to the pin file ${this.appender.pinFile.file}`)
    this.warnUnclean()
    out.stamp = true
    let first = true, caughtUp = false
    while (!this.stopping) {
      // the start-of-session pass is the first poll that could read the folder
      if (await this.poll({ first, startup, allowNew: true })) first = false
      if (this.stopping) break
      if (!first && !caughtUp && ![...this.pending.values()].some((c) => c.startup)) {
        caughtUp = true
        let n = 0
        for (const e of this.v.files.values()) if (e.latest.kind === 'file') n++
        out.print(`Every file found at the start is sealed (${plural(n, 'file', 'files')} in the ledger). Watching for changes.`)
      }
      await sleep(this.nextWait(), this.wake)
    }
    await this.session('watch-stopped')
    out.stamp = false
    const c = this.count
    out.print(`Stopped after ${formatDuration(Date.now() - startedAt)}: ${c.sealed} sealed, ${c.changed} changed, ${c.removed} removed. Head ${formatHead(this.v.head)}`)
    return EXIT_OK
  }

  async sealOnce(startedAt) {
    const { out } = this
    await this.session('scan')
    this.warnUnclean()
    const startup = isFirstScan(this.v) ? 'first' : 'unwatched'
    await this.poll({ first: true, startup, allowNew: false })
    // wait as long as files keep being sealed; give up on the rest after a minute without progress (longer when the
    // settle time is long: a file needs at least two looks, --settle seconds apart)
    const patience = Math.max(MINUTE, 2 * this.settleMs + 2 * this.intervalMs)
    let lastProgress = Date.now(), done = this.done()
    while (this.pending.size && !this.stopping) {
      if (Date.now() - lastProgress >= patience) break
      await sleep(this.nextWait(), this.wake)
      if (this.stopping) break
      await this.poll({ first: false, startup, allowNew: false })
      if (this.done() !== done) { done = this.done(); lastProgress = Date.now() }
    }
    for (const [p, c] of this.pending) {
      out.warn(`Not sealed: ${displayPath(p)} ${c.busySince !== null ? `could not be read (${c.busyCode}: open in another program, or no permission)` : 'kept changing'}. The next seal or watch picks it up.`)
    }
    const c = this.count
    if (this.stopping) {
      out.error(`Stopped before the seal finished: ${c.sealed} sealed, ${c.changed} changed, ${c.removed} removed so far. The ledger is complete up to record ${this.v.head.n}.`)
      return EXIT_FAIL
    }
    const what = c.sealed + c.changed + c.removed
      ? `Sealed ${c.sealed} new, ${c.changed} changed, ${c.removed} removed; ${formatCount(c.unchanged)} unchanged`
      : `Nothing new to seal: ${plural(c.unchanged, 'file', 'files')} unchanged`
    out.print(`${what} (${formatDuration(Date.now() - startedAt)}). Head ${formatHead(this.v.head)}`)
    return EXIT_OK
  }

  // the session record just written ended a watch that never recorded its stop
  warnUnclean() {
    const s = this.v.sessions.find((x) => x.type === 'watch' && x.clean === false && x.endedByN === this.v.head.n)
    if (s) this.out.warn(`The watch before this one (started in record ${s.startN}) has no stop record: it did not stop cleanly (a crash, a forced quit or a power loss). An audit shows it as a note.`)
  }

  done() { return this.count.sealed + this.count.changed + this.count.removed + this.count.unchanged }

  // how long to sleep: the poll interval, or less when a candidate settles (or a removal is due) sooner
  nextWait() {
    const now = Date.now()
    let next = now + this.intervalMs
    for (const c of this.pending.values()) if (c.busySince === null && c.since + this.settleMs < next) next = c.since + this.settleMs
    for (const t of this.absent.values()) if (t + this.settleMs < next) next = t + this.settleMs
    return Math.max(20, next - now)
  }

  warnOnce(key, msg) {
    if (this.warnedOnce.has(key)) return
    this.warnedOnce.add(key)
    this.out.warn(msg)
  }

  async poll({ first, startup, allowNew }) {
    const { out } = this
    let w
    try {
      w = await walk(this.root, { skip: this.skip, state: this.walkState })
    } catch (e) {
      if (this.kind === 'seal') throw new UserError(`Cannot read the folder ${this.root} (${e.code || e.message}).`, EXIT_USAGE)
      if (!this.rootDown) out.warn(`Cannot read the folder ${this.root} (${e.code || e.message}). Nothing is recorded as removed while it is out of reach; retrying every ${this.intervalMs / 1000} s.`)
      this.rootDown = true
      return false
    }
    if (this.rootDown) { out.print(`The folder ${this.root} can be read again.`); this.rootDown = false }
    for (const d of w.unreadable) this.warnOnce(`dir:${d}`, `Cannot open the folder ${displayPath(d)}; what is inside it is left as it was sealed until it can be read.`)
    for (const [p, names] of w.ambiguous) this.warnOnce(`amb:${p}`, `Not sealed: ${names.length} files are named ${displayPath(p)}, written in different Unicode forms (NFC and NFD). Rename one of them.`)
    for (const p of w.symlinks) this.warnOnce(`link:${p}`, `Skipped ${displayPath(p)}: it is a symbolic link (links are never followed or sealed).`)
    for (const raw of w.badNames) this.warnOnce(`name:${raw}`, `Skipped a file whose name cannot be stored: ${JSON.stringify(raw)}.`)

    const now = Date.now()
    // 1. candidates
    for (const [p, e] of w.files) {
      const k = this.known.get(p)
      if (k && (k.floor !== undefined ? k.size === e.size && k.floor === Math.floor(e.mtimeMs) : sameStat(k, e))) {
        if (first) this.count.unchanged++
        this.pending.delete(p)
        continue
      }
      let c = this.pending.get(p)
      if (!c) {
        if (!first && !allowNew) continue
        c = { size: e.size, mtimeMs: e.mtimeMs, ctimeMs: e.ctimeMs, since: now, firstAt: now, startup: first, busySince: null, busyCode: null, warned: false }
        this.pending.set(p, c)
      } else if (!sameStat(c, e)) {
        Object.assign(c, { size: e.size, mtimeMs: e.mtimeMs, ctimeMs: e.ctimeMs, since: now })
      }
      c.abs = e.abs
      if (this.kind === 'watch' && !c.warned && c.busySince === null && now - c.firstAt >= 5 * MINUTE) {
        c.warned = true
        out.warn(`${displayPath(p)} has kept changing for ${formatDuration(now - c.firstAt)}; it is sealed once it stops changing for ${this.settleMs / 1000} s.`)
      }
    }
    for (const p of [...this.pending.keys()]) if (!w.files.has(p)) this.pending.delete(p)

    // 2. removals
    const removeNow = new Set()
    for (const e of this.v.files.values()) {
      if (e.latest.kind !== 'file') continue
      const p = e.path
      if (w.files.has(p) || outOfSight(w, p) || this.skip(p)) { this.absent.delete(p); continue }
      if (first) removeNow.add(p)
      else if (this.kind === 'watch') {
        const t = this.absent.get(p) ?? now
        this.absent.set(p, t)
        if (now - t >= this.settleMs) removeNow.add(p)
      }
    }

    // 3. read the candidates that have settled
    const due = [...this.pending].filter(([, c]) => now - c.since >= this.settleMs).map(([p]) => p)
    const read = new Map()
    const free = [...this.buffers]
    await pool(due, HASHERS, async (p) => {
      if (this.stopping) return
      const c = this.pending.get(p)
      const buf = free.pop()
      try {
        const r = await hashFile(c.abs, { stop: () => this.stopping, buf })
        if (r.bytes !== c.size || !sameStat(c, r.before) || !sameStat(c, r.after)) {
          // it changed while it was read: wait for it to settle again
          Object.assign(c, { size: r.after.size, mtimeMs: r.after.mtimeMs, ctimeMs: r.after.ctimeMs, since: Date.now(), busySince: null })
          return
        }
        this.pending.delete(p)
        this.known.set(p, { size: c.size, mtimeMs: c.mtimeMs, ctimeMs: c.ctimeMs })
        const v = { sha256: r.sha256, bytes: String(r.bytes), observedAt: r.observedAt, startup: c.startup }
        const m = isoOf(c.mtimeMs)
        if (m) v.modifiedAt = m
        read.set(p, v)
      } catch (e) {
        if (e instanceof Stopped) return
        if (e.code === 'ENOENT') { this.pending.delete(p); return }
        const t = Date.now()
        if (c.busySince === null) c.busySince = t
        c.busyCode = e.code || 'error'
        if (this.kind === 'watch' && !c.warned && t - c.busySince >= MINUTE) {
          c.warned = true
          out.warn(`Cannot read ${displayPath(p)} for ${formatDuration(t - c.busySince)} (${c.busyCode}${BUSY.has(e.code) ? ': open in another program, or no permission' : ''}). Still trying.`)
        }
      } finally {
        free.push(buf)
      }
    })
    if (this.stopping && !read.size && !removeNow.size) return true

    // 4. seal: the start-of-session files with the start events, the rest with the watch events. Each plan sees the
    //    whole folder; paths that belong to the other plan are passed as present-but-unread, so neither seals or
    //    removes them twice.
    const groups = [[startup, new Map([...read].filter(([, v]) => v.startup)), first ? removeNow : new Set()],
      ['watch', new Map([...read].filter(([, v]) => !v.startup)), first ? new Set() : removeNow]]
    for (const [mode, seal, remove] of groups) {
      if (!seal.size && !remove.size) continue
      if (await this.appender.sync()) { this.reload(); }
      const files = new Map()
      for (const e of this.v.files.values()) if (e.latest.kind === 'file' && !remove.has(e.path)) files.set(e.path, null)
      for (const [p, v] of seal) files.set(p, { sha256: v.sha256, bytes: v.bytes, observedAt: v.observedAt, ...(v.modifiedAt ? { modifiedAt: v.modifiedAt } : {}) })
      const items = planSeal(this.v, files, { mode, station: this.station, observedAt: new Date().toISOString(), ignore: this.ignore })
      const sealedPaths = new Set(items.map((x) => x.f.path))
      for (const p of seal.keys()) if (!sealedPaths.has(p)) this.count.unchanged++
      const recs = await this.appender.append(items, this.key.privateKey)
      for (const r of recs) {
        if (r.kind === 'file-removed') this.known.delete(r.f.path)
        this.show(r)
      }
      for (const p of remove) this.absent.delete(p)
    }
    return true
  }

  // after the ledger was read again from disk (grown by another program), what it says was last sealed
  reload() {
    for (const e of this.v.files.values()) {
      const l = e.latest
      if (l.kind === 'file' && !this.known.has(e.path) && typeof l.modifiedAt === 'string') this.known.set(e.path, { size: Number(l.bytes), floor: Date.parse(l.modifiedAt) })
    }
  }

  show(r) {
    const f = r.f, out = this.out
    const tag = f.event.endsWith('-unwatched') ? out.paint('dim', '  (while nothing was watching)') : ''
    if (r.kind === 'file') {
      const changed = f.event === 'changed' || f.event === 'changed-unwatched'
      if (changed) this.count.changed++
      else this.count.sealed++
      out.event(changed ? 'changed' : 'sealed', changed ? 'yellow' : 'green', `${displayPath(f.path)}  ${formatBytes(f.bytes)}  ${f.sha256.slice(0, 8)}…${tag}`)
    } else if (r.kind === 'file-removed') {
      this.count.removed++
      out.event('removed', 'red', `${displayPath(f.path)}${tag}`)
    }
  }
}

return { DEFAULT_SETTLE_S, pinFileFor, wrongRole, openForWriting, runSession }
})()

// ---------------------------------------------------------------------------------------------- agent/src/lab.mjs
const __iqc_lab = (() => {
// The ledgers of a lab, as an agent step, a trace or a lab-wide audit needs them: found under folders by core's rule
// (discoverLedgers: every ImmutableQC/ledger.jsonl up to 6 folders deep, and every *.ledger.jsonl, never following a
// symbolic link), read and verified whole (kept in memory while a file's size and modification time stay the same),
// and traced with core's auditMany. Nothing here decides a rule of the format: core does.
const { readdir, realpath } = __node_fs_promises
const { statSync } = __node_fs
const { join, dirname, basename, relative, isAbsolute, sep } = __node_path
const { discoverLedgers, auditMany, planStep, createHeader, createRecords, verifyLedger, serializeLine, generateKeyPair, publicKeyHex, sha256Hex, LEDGER_DIR, LEDGER_FILE } = __core
const { UserError, EXIT_USAGE, whenUTC } = __iqc_util
const { readLedgerSettled } = __iqc_ledger
const { peekLock, lockState } = __iqc_lock

const DEPTH = 6

// The relative paths (raw, "/" between segments) of the files under dir that could be ledgers: ledger.jsonl inside a
// folder named ImmutableQC, and *.ledger.jsonl, at most 6 folders deep (core's discoverLedgers picks them). Folders are
// listed by name only (no file is opened); symbolic links are skipped. A folder that cannot be listed is left out
// (the top one is an error).
async function ledgerCandidates(dir) {
  const out = []
  const stack = [{ abs: dir, rel: '', depth: 0 }]
  while (stack.length) {
    const { abs, rel, depth } = stack.pop()
    let entries
    try {
      entries = await readdir(abs, { withFileTypes: true })
    } catch (e) {
      if (depth === 0) throw new UserError(`Cannot read the folder ${dir} (${e.code || e.message}).`, EXIT_USAGE)
      continue
    }
    for (const ent of entries) {
      const r = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isSymbolicLink()) continue
      if (ent.isDirectory()) {
        if (depth < DEPTH || (depth === DEPTH && ent.name === LEDGER_DIR)) stack.push({ abs: join(abs, ent.name), rel: r, depth: depth + 1 })
      } else if (ent.isFile() && ((ent.name === LEDGER_FILE && basename(abs) === LEDGER_DIR) || ent.name.endsWith('.ledger.jsonl'))) out.push(r)
    }
  }
  return out.sort()
}

// The ledgers under dir, by core's rule: [{abs, rootAbs | null, rel, root (raw, relative to dir) | null}].
async function discoverUnder(dir) {
  return discoverLedgers(await ledgerCandidates(dir)).map((d) => ({
    abs: join(dir, ...d.ledgerPath.split('/')),
    rootAbs: d.root === null ? null : d.root === '' ? dir : join(dir, ...d.root.split('/')),
    rel: d.ledgerPath,
    root: d.root,
  }))
}

// A ledger given by path (--ledger): ImmutableQC/ledger.jsonl has the folder around ImmutableQC as its root; any other
// file has no file root (a reviewer's *.ledger.jsonl, a ledger kept elsewhere).
function ledgerAt(abs) {
  const isFolderLedger = basename(abs) === LEDGER_FILE && basename(dirname(abs)) === LEDGER_DIR
  return { abs, rootAbs: isFolderLedger ? dirname(dirname(abs)) : null, rel: abs, root: null }
}

// Reads and verifies ledgers, keeping each verified ledger while its file's size and modification time stay the same
// (the MCP server asks again on every call).
class LedgerCache {
  constructor() { this.map = new Map() }

  async read(abs) {
    const lockPath = basename(abs) === LEDGER_FILE ? join(dirname(abs), 'agent.lock') : abs + '.lock'
    const r = await readLedgerSettled(abs, { agentRunning: () => lockState(peekLock(lockPath)) === 'live' })
    return r
  }

  async get(abs) {
    const k = this.map.get(abs)
    let st = null
    try { st = statSync(abs) } catch { /* read() says why */ }
    if (k && st && k.stat.size === st.size && k.stat.mtimeMs === st.mtimeMs) return k.verified
    const r = await this.read(abs)
    this.map.set(abs, { verified: r.verified, stat: r.stat })
    return r.verified
  }
}

// The ledgers to trace against: those found under each search folder, then the extra ones (the step's own ledger),
// each once (by its real path). label: its root (or file) relative to the first search folder when inside it.
async function labLedgers(searchDirs, { extra = [], cache = new LedgerCache() } = {}) {
  const seen = new Set(), list = []
  const base = searchDirs[0] || null
  const add = async (d) => {
    let real
    try { real = await realpath(d.abs) } catch (e) { throw new UserError(`Cannot read the ledger ${d.abs} (${e.code || e.message}).`, EXIT_USAGE) }
    if (seen.has(real)) return
    seen.add(real)
    const where = d.rootAbs || d.abs
    const rel = base ? relative(base, where) : ''
    const label = base && !rel.startsWith('..') && !isAbsolute(rel) ? (rel ? rel.split(sep).join('/') : basename(where)) : where
    const verified = await cache.get(d.abs)
    list.push({ ...d, label, verified })
  }
  for (const dir of searchDirs) for (const d of await discoverUnder(dir)) await add(d)
  for (const d of extra) await add(d)
  return list
}

// ------------------------------------------------------------------------------------------------- trace (probe)
// To trace files without writing anything, core's auditMany is given one more ledger, made in memory and never
// saved: a single step whose inputs are the files asked about, signed with a key made for it. Its inputs come back
// measured, derived or untraced, with the trees back to measurements, exactly as the audit would trace a recorded step.
let _probeKey = null
const PROBE_STATION = 'trace'

async function probeLedger(refs) {
  if (!_probeKey) _probeKey = generateKeyPair({ extractable: false })
  const key = await _probeKey
  const at = new Date().toISOString()
  const header = await createHeader({ station: PROBE_STATION, privateKey: key.privateKey, publicKeyHex: await publicKeyHex(key.publicKey), createdAt: at })
  const out = { path: 'trace', sha256: sha256Hex(`immutableqc trace ${at} ${Math.random()}`), bytes: 0 }
  const item = planStep({ station: PROBE_STATION, actor: 'trace', action: 'Trace the files asked about', inputs: refs, outputs: [out], at })
  const records = await createRecords({ head: { n: 0, h: header.g }, items: [item], privateKey: key.privateKey })
  return verifyLedger([header, ...records].map(serializeLine).join(''))
}

// refs: [{path, sha256, bytes}] (path in its stored form). Returns {inputs: [core's input objects, in order, each with
// tree: its node in the trace tree], report, lineage: core's complete summary for all the refs together (measured,
// untraced, over, cycle, empty, tracesToMeasured, sentence: never cut by a tree's size), notes}. ledgers: from
// labLedgers. stationKeys and reviewerKeys are core's options (which ledgers count as measuring).
async function traceRefs(ledgers, refs, { maxDepth, stationKeys, reviewerKeys } = {}) {
  const probe = await probeLedger(refs)
  // the probe is first, so its tree is built before the shared tree budget is used up by the lab's own steps
  const entries = [{ verified: probe, root: null, files: null, label: PROBE_STATION }]
  for (const L of ledgers) entries.push({ verified: L.verified, root: L.root ?? null, files: null, label: L.label, ledgerPath: L.rel })
  const report = auditMany(entries, { maxDepth, where: 'command line', stationKeys: stationKeys && stationKeys.length ? stationKeys : undefined, reviewerKeys: reviewerKeys && reviewerKeys.length ? reviewerKeys : undefined })
  const li = 0
  const step = report.steps.find((s) => s.ledger === li)
  const lo = report.lineage.outputs.find((o) => o.ledger === li)
  const nodes = lo && lo.tree ? lo.tree.inputs : []
  // inputs are deduplicated by core (an exact duplicate is left out): match them back by reference
  const key = (r) => `${r.sha256}:${r.bytes}:${r.path}`
  const byKey = new Map(step.inputs.map((x, k) => [key(x), { ...x, tree: nodes[k] || null }]))
  // with no station keys listed, core says which keys counted as measuring (an item for review since decision 1)
  const notes = [...report.forReview, ...report.notes].filter((n) => n.code === 'station-keys-not-listed').map((n) => n.message)
  return { inputs: refs.map((r) => byKey.get(key({ ...r, bytes: String(r.bytes) })) || null), report, probeLedger: li, lineage: step.lineage, notes }
}

// ------------------------------------------------------------------------------------------------ plain words
const stepOf = (report, ref) => (ref ? report.steps.find((s) => s.ledger === ref.ledger && s.n === ref.n) : null)
const labelOf = (report, i) => (report.ledgers[i] ? report.ledgers[i].label : `ledger ${i + 1}`)
// the key id of the ledger that sealed a file: "measured" means that ledger sealed these bytes, so an agent compares this
// with its instruments' keys (a file sealed by a fresh key on another computer is measured too)
const keyOf = (report, i) => (report.ledgers[i] && typeof report.ledgers[i].keyId === 'string' ? report.ledgers[i].keyId : null)

// One input's trace state as a short phrase: what a person (or an agent) reads.
function stateText(report, x) {
  if (!x) return 'not traced'
  if (x.state === 'measured') {
    const m = x.measured[0]
    const again = x.changedAfter ? `; that file was sealed again later (record ${x.changedAfter.n} of ${labelOf(report, x.changedAfter.ledger)}, ${whenUTC(x.changedAfter.observedAt)}): it changed after this version` : ''
    const k = keyOf(report, m.ledger)
    return `measured: sealed by ${m.station || labelOf(report, m.ledger)}${k ? ` (key id ${k})` : ''} as ${m.path} (record ${m.n}, ${whenUTC(m.observedAt)})${again}`
  }
  if (x.state === 'derived') {
    const s = stepOf(report, x.step)
    return `derived: written by the agent step in record ${x.step.n} of ${labelOf(report, x.step.ledger)}${s ? ` (${s.actor}: ${s.action})` : ''}`
  }
  return 'untraced: it matches no sealed measurement and no recorded agent step output'
}

// The same, as plain data (for --json and the MCP tools).
function stateData(report, x) {
  if (!x) return { state: 'untraced' }
  const o = { state: x.state }
  if (x.state === 'measured') {
    const m = x.measured[0]
    o.measured = { ledgerId: m.ledgerId, ledger: labelOf(report, m.ledger), station: m.station, keyId: keyOf(report, m.ledger), path: m.path, record: m.n, sealedAt: m.observedAt, event: m.event }
    if (x.measured.length > 1 || x.measuredMore) o.measured.alsoSealed = x.measured.length - 1 + (x.measuredMore || 0)
    o.changedAfterSeal = !!x.changedAfter
    if (x.changedAfter) o.sealedAgain = { ledger: labelOf(report, x.changedAfter.ledger), record: x.changedAfter.n, at: x.changedAfter.observedAt }
  } else if (x.state === 'derived') {
    const s = stepOf(report, x.step)
    o.derived = { ledgerId: x.step.ledgerId, ledger: labelOf(report, x.step.ledger), record: x.step.n, ...(s ? { actor: s.actor, tool: s.tool, action: s.action, at: s.at } : {}) }
  }
  o.text = stateText(report, x)
  return o
}

// A trace tree as lines of text: each input, with what wrote or sealed it, its inputs indented below.
function treeLines(report, node, { indent = '', max = 400 } = {}) {
  const lines = []
  const walk = (n, pad) => {
    if (lines.length >= max) return
    if (n.stop === 'size') { lines.push(`${pad}… and ${n.more} more`); return }
    let t
    if (n.state === 'measured') t = `measured on ${n.measured.station || labelOf(report, n.measured.ledger)} (record ${n.measured.n}, ${whenUTC(n.measured.observedAt)})`
    else if (n.state === 'derived') { const s = stepOf(report, n.step); t = `derived: record ${n.step.n} of ${labelOf(report, n.step.ledger)}${s ? ` (${s.actor}: ${s.action})` : ''}` }
    else t = 'untraced: nothing measured it'
    const stop = n.stop === 'cycle' ? ' [a cycle: stops here]' : n.stop === 'shown above' ? ' [shown above]' : n.stop === 'depth' ? ' [too deep: stops here]' : ''
    lines.push(`${pad}${n.path}  ${n.sha256.slice(0, 12)}…  ${t}${stop}`)
    for (const c of n.inputs || []) walk(c, pad + '  ')
  }
  walk(node, indent)
  if (lines.length >= max) lines.push(`${indent}…(the tree is cut at ${max} lines)`)
  return lines
}

// What a tree rests on: the measured files and the untraced inputs it reaches (counted by SHA-256).
function treeLeaves(node) {
  const measured = new Set(), untraced = new Set()
  let cut = false
  const walk = (n) => {
    if (n.stop === 'size' || n.stop === 'depth') { cut = true; return }
    if (n.state === 'measured') measured.add(n.sha256)
    else if (n.state === 'untraced') untraced.add(n.sha256)
    for (const c of n.inputs || []) walk(c)
  }
  walk(node)
  return { measured: measured.size, untraced: untraced.size, cut }
}

return { ledgerCandidates, discoverUnder, ledgerAt, LedgerCache, labLedgers, traceRefs, stateText, stateData, treeLines, treeLeaves }
})()

// ---------------------------------------------------------------------------------------------- agent/src/audit.mjs
const __iqc_audit = (() => {
// iqc audit: every ledger in the folder (core's discoverLedgers: the folder's own ImmutableQC/ledger.jsonl, every
// ImmutableQC/ledger.jsonl in the folders under it, up to 6 deep, and every *.ledger.jsonl reviewer ledger), plus any
// given with --ledger; each verified whole, every file under each ledger's folder read (streaming SHA-256), and one
// verdict from core: audit() for a folder that holds one ledger of sealed files and nothing else (the report the app
// reads today), auditMany() for a lab (several ledgers, agent steps, reviews, or a --pin-file to check).
// Exit 0 pass, 3 review, 1 fail, 2 usage or read error. --report writes core's HTML report, --json its JSON (- for
// standard output). Nothing is written to a ledger or a data folder, and no lock is taken.
const { writeFileSync, readFileSync, existsSync, statSync } = __node_fs
const { resolve, join, relative, isAbsolute, sep, basename, dirname } = __node_path
const { audit, auditMany, renderReportHTML, ignoreMatcher, formatBytes, formatCount, formatHead, decodePath, isNeverDataPath } = __core
const { AGENT, UserError, EXIT_OK, EXIT_FAIL, EXIT_USAGE, EXIT_REVIEW, pool, plural } = __iqc_util
const { dataFolder, locate, displayPath, relPathOrNull } = __iqc_paths
const { readLedgerSettled } = __iqc_ledger
const { peekLock, lockState, describeLock } = __iqc_lock
const { walk, outOfSight, hashFile } = __iqc_scan
const { discoverUnder, ledgerAt } = __iqc_lab

const MAX_PROBLEMS = 30, MAX_ITEMS = 10

// Reads the files present: path -> {sha256, bytes}, or null for a file that is there but could not be read (and for
// sealed paths out of sight). Files that are ignored and were never sealed are not read.
async function readFolder(root, verified, { ignore = [], own = new Set(), out, label = 'Reading' } = {}) {
  let w
  try {
    w = await walk(root, { skip: (p) => own.has(p) })
  } catch (e) {
    throw new UserError(`Cannot read the folder ${root} (${e.code || e.message}).`, EXIT_USAGE)
  }
  const ig = ignoreMatcher(ignore)
  const sealed = verified ? verified.files : new Map()
  const files = new Map()
  const todo = []
  for (const [p, e] of w.files) if (!ig(p) || sealed.has(p)) todo.push([p, e])
  for (const p of w.unreadableFiles) if (!ig(p) || sealed.has(p)) files.set(p, null)
  for (const p of w.ambiguous.keys()) files.set(p, null)
  for (const e of sealed.values()) if (!w.files.has(e.path) && outOfSight(w, e.path)) files.set(e.path, null)
  const total = todo.reduce((a, [, e]) => a + e.size, 0)
  let doneFiles = 0, doneBytes = 0, unread = 0
  const bufs = Array.from({ length: 4 }, () => Buffer.allocUnsafe(1 << 20))
  await pool(todo, 4, async ([p, e]) => {
    const buf = bufs.pop()
    try {
      const r = await hashFile(e.abs, { buf })
      files.set(p, { sha256: r.sha256, bytes: String(r.bytes) })
    } catch {
      files.set(p, null)
      unread++
    } finally {
      bufs.push(buf)
    }
    doneFiles++
    doneBytes += e.size
    if (out) out.progress(`${label} ${formatCount(doneFiles)} of ${formatCount(todo.length)} files (${formatBytes(doneBytes)} of ${formatBytes(total)})`)
  })
  if (out) out.clearProgress()
  return { files, walk: w, unread, read: todo.length - unread }
}

const inside = (dir, abs) => { const r = relative(dir, abs); return !!r && r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r) }
const relLabel = (base, abs) => { const r = relative(base, abs); return r && !r.startsWith('..') && !isAbsolute(r) ? r.split(sep).join('/') : abs }

// The ledgers an audit of `root` covers: [{abs, rootAbs | null, label, ledgerPath, own, nested, lockPath, isFolderOwn,
// unpaired?, read?}]. The folder's own ledger is <root>/ImmutableQC/ledger.jsonl. When there is none, a ledger kept
// elsewhere (given with --ledger, or found as a *.ledger.jsonl) that seals files or holds agent steps is paired with the
// folder, whatever its file name or the order of the --ledger options: it is audited against the folder. A ledger that
// seals files pairs only when a file it seals is in the folder (outside the other ledgers' folders); one that does not
// is unpaired, and core makes that the problem ledger-not-paired, never a wrong root (N2, N6); one that pairs is
// marked paired, and core puts it to review when a folder inside may be the one it seals. A copy of a ledger that
// has its own folder here (the same ledger id) is never paired: core checks it as a copy. A ledger with nothing but
// reviews and sessions has no file root. A ledger given in an ImmutableQC folder apart from the folder (neither inside
// it nor holding it) is kept elsewhere when the folder has no ledger of its own. Every other ledger given by path has the
// root it sits in (ImmutableQC/ledger.jsonl) or none, and core says "files not checked" about a ledger that seals files
// and has no folder.
async function ledgersOf(root, ledgerOpts = [], { pinFile = null, out = null } = {}) {
  const given = ledgerOpts.map((p) => { let a = resolve(p); try { if (statSync(a).isDirectory()) a = join(a, 'ledger.jsonl') } catch { /* checked below */ } return a })
  for (const a of given) if (!existsSync(a)) throw new UserError(`No ledger at ${a} (given with --ledger).`, EXIT_USAGE)
  const ownLoc = locate(root, null)
  const list = []
  const seen = new Map()
  const add = (e, isGiven = false) => {
    const old = seen.get(e.abs)
    if (old) { if (isGiven) old.given = true; return }
    e.given = isGiven
    seen.set(e.abs, e)
    list.push(e)
  }
  if (existsSync(ownLoc.ledgerPath)) add({ abs: ownLoc.ledgerPath, rootAbs: root, own: new Set(ownLoc.own), lockPath: ownLoc.lockPath, isFolderOwn: true, ledgerPath: ownLoc.shown })
  for (const d of await discoverUnder(root)) {
    if (d.rootAbs === root) continue // the folder's own ledger, above
    const L = d.rootAbs ? locate(d.rootAbs, null) : null
    add({ abs: d.abs, rootAbs: d.rootAbs, own: L ? new Set(L.own) : null, lockPath: L ? L.lockPath : d.abs + '.lock', ledgerPath: d.rel })
  }
  for (const a of given) {
    const d = ledgerAt(a)
    const L = d.rootAbs ? locate(d.rootAbs, null) : null
    add({ abs: a, rootAbs: d.rootAbs, own: L ? new Set(L.own) : null, lockPath: L ? L.lockPath : basename(a) === 'ledger.jsonl' ? join(dirname(a), 'agent.lock') : a + '.lock', ledgerPath: relLabel(root, a) }, true)
  }
  // pair a ledger kept elsewhere with the folder (by what it holds, not by its name or position)
  if (!list.some((e) => e.isFolderOwn)) {
    // one given in an ImmutableQC folder apart from the audited folder (a store of ledgers, a backup) is kept elsewhere
    // too: never audited against the folder it sits in, which is not the one audited (N2). One whose folder holds the
    // audited folder keeps it.
    for (const e of list) if (e.given && e.rootAbs && e.rootAbs !== root && !inside(root, e.rootAbs) && !inside(e.rootAbs, root)) Object.assign(e, { rootAbs: null, own: null })
    for (const e of list) e.read ||= await readEntry(e, out)
    const idOf = (e) => (e.read.verified.header ? e.read.verified.header.ledgerId : null)
    const rootedIds = new Set(list.filter((e) => e.rootAbs).map(idOf).filter(Boolean))
    const cand = list.filter((e) => !e.rootAbs && !rootedIds.has(idOf(e)))
    const kinds = (e) => e.read.verified.kinds || {}
    const sealsFiles = (e) => !!(kinds(e).file || kinds(e)['file-removed'])
    const hasSteps = (e) => !!kinds(e).step
    // a file it seals is in the folder, outside the other ledgers' folders; in a folder that holds other ledgers (a lab
    // folder), with the size it was sealed at too, as a file of the same name alone does not show it is that folder
    // (N2). A ledger whose sealed files were all removed, by recorded removals, or that seals none, pairs as before.
    const others = list.filter((o) => o.rootAbs).map((o) => o.rootAbs)
    const fits = (e) => {
      const live = [...e.read.verified.files.values()].filter((f) => f.latest.kind === 'file' && !isNeverDataPath(f.path))
      return !live.length || live.some((f) => {
        let abs
        try { abs = join(root, ...decodePath(f.path).split('/')) } catch { return false }
        if (others.some((d) => d === abs || inside(d, abs))) return false
        try { const st = statSync(abs); return st.isFile() && (!others.length || String(st.size) === String(f.latest.bytes)) } catch { return false }
      })
    }
    const order = [...cand.filter((e) => e.given && sealsFiles(e)), ...cand.filter((e) => !e.given && sealsFiles(e)), ...cand.filter((e) => e.given && !sealsFiles(e) && hasSteps(e)), ...cand.filter((e) => !e.given && !sealsFiles(e) && hasSteps(e))]
    let pick = null
    for (const e of order) {
      if (fits(e)) { pick = e; break }
      e.unpaired = true
    }
    if (pick) {
      const L = locate(root, pick.abs)
      Object.assign(pick, { rootAbs: root, own: new Set(L.own), lockPath: L.lockPath, isFolderOwn: true, paired: true })
    }
  }
  // each folder's files leave out the other ledgers' folders and files inside it (core marks sealed paths there
  // "excluded", not missing), and the pin file
  for (const e of list) {
    if (!e.rootAbs) continue
    e.own ||= new Set()
    e.nested = []
    const hide = (abs) => { const p = relPathOrNull(e.rootAbs, abs); if (p) { e.own.add(p); e.nested.push(p) } }
    for (const o of list) {
      if (o === e) continue
      if (o.rootAbs && inside(e.rootAbs, o.rootAbs)) hide(o.rootAbs)
      if (!o.rootAbs && inside(e.rootAbs, o.abs)) hide(o.abs)
    }
    if (pinFile && inside(e.rootAbs, pinFile)) hide(pinFile)
  }
  for (const e of list) e.label = e.rootAbs ? (e.rootAbs === root ? basename(root) || root : relLabel(root, e.rootAbs)) : relLabel(root, e.abs)
  return list
}

// A ledger read and verified whole (the agent's lock says whether an agent is writing it now).
async function readEntry(e, out, progress = 'Checking') {
  const lock = peekLock(e.lockPath)
  const live = lockState(lock) === 'live'
  const r = await readLedgerSettled(e.abs, { agentRunning: () => live, onProgress: out ? (d, t) => out.progress(`${progress} ${e.label || e.ledgerPath}: ${formatCount(d)} of ${formatCount(t)} records`) : undefined })
  if (out) out.clearProgress()
  return { ...r, lock, live }
}

// Reads, verifies and (for a ledger with a folder) reads the files of each ledger, then audits them together with
// core's auditMany. Used by iqc audit and the MCP server's audit_summary.
async function auditLedgers(list, opts, { out, folder, pinLines } = {}) {
  const entries = []
  for (const e of list) {
    const r = e.read || await readEntry(e, out)
    const lock = r.lock || peekLock(e.lockPath)
    if (r.live && out) out.note(`An agent is writing ${e.label} now (${describeLock(lock.info)}): a file written during the audit may show as changed or not sealed. Audit again to be sure.`)
    let files = null
    if (e.rootAbs) {
      const f = await readFolder(e.rootAbs, r.verified, { ignore: opts.ignore, own: e.own, out, label: `Reading ${e.label}:` })
      files = f.files
      if (out) {
        for (const p of f.walk.symlinks) out.note(`Skipped ${e.label}/${displayPath(p)}: a symbolic link (links are never followed or sealed).`)
        for (const [p] of f.walk.ambiguous) out.note(`Not checked: more than one file is named ${e.label}/${displayPath(p)}, in different Unicode forms (NFC and NFD).`)
      }
    }
    entries.push({ verified: r.verified, root: e.rootAbs ? e.label : null, files, label: e.label, ledgerPath: e.ledgerPath, nested: e.nested || [], folderOwn: !!e.isFolderOwn, unpaired: !!e.unpaired, paired: !!e.paired })
  }
  return auditMany(entries, {
    expectHeads: opts['expect-head'] && opts['expect-head'].length ? opts['expect-head'] : undefined,
    expectKeyIds: opts['expect-key'] && opts['expect-key'].length ? opts['expect-key'] : undefined,
    stationKeys: opts['station-key'] && opts['station-key'].length ? opts['station-key'] : undefined,
    reviewerKeys: opts['reviewer-key'] && opts['reviewer-key'].length ? opts['reviewer-key'] : undefined,
    allowChanges: opts['allow-changes'] || [], pinLines, strict: !!opts.strict, where: 'command line', tool: AGENT, ignore: opts.ignore, folder,
  })
}

function readPinFile(file) {
  if (!file) return undefined
  try {
    return readFileSync(resolve(file), 'utf8')
  } catch (e) {
    throw new UserError(`Cannot read the pin file ${resolve(file)} (${e.code || e.message}).`, EXIT_USAGE)
  }
}

async function runAudit({ folder, opts, out, stdout = process.stdout }) {
  const root = dataFolder(folder)
  const pinText = readPinFile(opts['pin-file'])
  const list = await ledgersOf(root, opts.ledgers || [], { pinFile: opts['pin-file'] ? resolve(opts['pin-file']) : null })
  if (!list.length) {
    throw new UserError(`No ledger at ${join(root, 'ImmutableQC', 'ledger.jsonl')}, and none in the folders under it (up to 6 deep). Seal the folder first (iqc seal or iqc watch), give the folder that holds the ledgers, or give a ledger with --ledger <file> (for one that was renamed or moved).`, EXIT_USAGE)
  }
  const shownFolder = folder == null ? '.' : folder
  let report, single = null
  // the single-ledger audit takes one expected head without a ledger id and one key, and has no station or reviewer keys
  const eh = opts['expect-head'] || [], ek = opts['expect-key'] || []
  const simple = eh.length <= 1 && !(eh[0] && eh[0].ledgerId) && ek.length <= 1 && !(opts['station-key'] || []).length && !(opts['reviewer-key'] || []).length
  if (list.length === 1 && list[0].isFolderOwn && pinText === undefined && simple) {
    // one ledger of the folder's own: the single-ledger audit, unless it holds agent steps or reviews
    const e = list[0]
    const r = e.read || await readEntry({ ...e, label: 'the ledger' }, out)
    const lock = r.lock || peekLock(e.lockPath), live = r.live !== undefined ? r.live : lockState(lock) === 'live'
    e.read = r
    const v = r.verified
    if (!(v.kinds && (v.kinds.step || v.kinds.review))) {
      if (live) out.note(`An agent is sealing this folder now (${describeLock(lock.info)}): a file written during the audit may show as changed or not sealed. Audit again to be sure.`)
      const { files, walk: w } = await readFolder(root, v, { ignore: opts.ignore, own: e.own, out, label: 'Reading' })
      for (const p of w.symlinks) out.note(`Skipped ${displayPath(p)}: a symbolic link (links are never followed or sealed).`)
      for (const [p] of w.ambiguous) out.note(`Not checked: more than one file is named ${displayPath(p)}, in different Unicode forms (NFC and NFD).`)
      report = audit(v, files, {
        expectHead: eh[0] ? { n: eh[0].n, h: eh[0].h } : undefined, expectKeyId: ek[0], allowChanges: opts['allow-changes'] || [], strict: !!opts.strict,
        where: 'command line', tool: AGENT, ignore: opts.ignore, folder: shownFolder, paired: !!e.paired, ledgerPath: e.ledgerPath,
      })
      single = e
    }
  }
  if (!report) report = await auditLedgers(list, opts, { out, folder: shownFolder, pinLines: pinText })
  const written = []
  const save = (file, text, what) => {
    try {
      writeFileSync(resolve(file), text)
      written.push([what, resolve(file)])
    } catch (e) {
      throw new UserError(`Cannot write the ${what} to ${resolve(file)} (${e.code || e.message}).`, EXIT_USAGE)
    }
  }
  if (opts.report) save(opts.report, renderReportHTML(report), 'report')
  if (opts.json === '-') stdout.write(JSON.stringify(report, null, 2) + '\n')
  else if (opts.json) save(opts.json, JSON.stringify(report, null, 2) + '\n', 'JSON report')
  if (single) printReport(report, { out, loc: { shown: single.ledgerPath }, written })
  else printMany(report, { out, written })
  return exitOf(report)
}

const exitOf = (report) => (report.verdict === 'pass' ? EXIT_OK : report.verdict === 'review' ? EXIT_REVIEW : EXIT_FAIL)

function printReport(report, { out, loc, written }) {
  const pass = report.verdict === 'pass', review = report.verdict === 'review'
  const c = report.counts
  const sentence = report.summary.replace(/^(?:Pass|Review|Fail): /, '').replace(/^./, (ch) => ch.toUpperCase())
  const word = pass ? out.paint('green', out.paint('bold', 'PASS')) : review ? out.paint('yellow', out.paint('bold', 'REVIEW')) : out.paint('red', out.paint('bold', 'FAIL'))
  const verdict = `${word}  ${sentence}`
  // with --quiet, a pass prints nothing (the exit code says it); a review or a fail prints its verdict and reasons
  const say = pass ? (s) => out.print(s) : (s) => out.result(s)
  say(verdict)
  if (report.problems.length) {
    say(out.paint('bold', 'Problems'))
    for (const p of report.problems.slice(0, MAX_PROBLEMS)) say(`  ${out.paint('red', '✗')} ${p.message}`)
    if (report.problems.length > MAX_PROBLEMS) say(`  …and ${formatCount(report.problems.length - MAX_PROBLEMS)} more (every one is in the report: --report or --json).`)
  }
  if (report.forReview && report.forReview.length) {
    say(out.paint('bold', report.strict ? 'For review (failures in strict mode)' : 'For review (recorded changes, not failures)'))
    for (const g of report.forReview) {
      say(`  ${out.paint('yellow', '!')} ${g.message}`)
      for (const x of g.items.slice(0, MAX_ITEMS)) say(`      ${x}`)
      if (g.items.length > MAX_ITEMS) say(`      …and ${formatCount(g.items.length - MAX_ITEMS)} more`)
    }
  }
  if (report.notes.length) {
    const strictFail = report.strict
    const sayN = strictFail ? say : (s) => out.print(s)
    sayN(out.paint('bold', strictFail ? 'Notes (failures in strict mode)' : 'Notes (not failures)'))
    for (const n of report.notes) {
      sayN(`  ${out.paint('yellow', '•')} ${n.message}`)
      for (const x of n.items.slice(0, MAX_ITEMS)) sayN(`      ${x}`)
      if (n.items.length > MAX_ITEMS) sayN(`      …and ${formatCount(n.items.length - MAX_ITEMS)} more`)
    }
  }
  const L = report.ledger
  out.print(`${out.paint('dim', 'Ledger ')}  ${loc.shown}: ${plural(L.records, 'record', 'records')}${L.station ? `, station ${L.station}` : ''}${L.keyId ? `, key id ${L.keyId}` : ''}`)
  if (L.head) out.print(`${out.paint('dim', 'Head   ')}  ${L.head.n}:${L.head.h}`)
  const parts = [`${c.match} match`]
  if (c.changed) parts.push(`${c.changed} changed`)
  if (c.missing) parts.push(`${c.missing} missing`)
  if (c.removed) parts.push(`${c.removed} removed (recorded)`)
  if (c.backAfterRemoval) parts.push(`${c.backAfterRemoval} back after removal`)
  if (c.notChecked) parts.push(`${c.notChecked} not checked`)
  if (c.excluded) parts.push(`${c.excluded} left out of the audit`)
  out.print(`${out.paint('dim', 'Files  ')}  ${plural(c.sealed, 'file', 'files')} sealed: ${parts.join(', ')}${c.notSealed ? `; ${plural(c.notSealed, 'file', 'files')} not sealed` : ''}; read ${plural(c.filesRead, 'file', 'files')} (${formatBytes(c.bytesRead)})`)
  for (const [what, file] of written) out.print(`${out.paint('dim', what === 'report' ? 'Report ' : 'JSON   ')}  ${file}`)
}

// The verdict of a lab-wide audit (auditMany): the verdict and its sentence, problems, items for review and notes,
// then one line per ledger and the agent steps.
function printMany(report, { out, written }) {
  const pass = report.verdict === 'pass', review = report.verdict === 'review'
  const c = report.counts
  const sentence = report.summary.replace(/^(?:Pass|Review|Fail): /, '').replace(/^./, (ch) => ch.toUpperCase())
  const word = pass ? out.paint('green', out.paint('bold', 'PASS')) : review ? out.paint('yellow', out.paint('bold', 'REVIEW')) : out.paint('red', out.paint('bold', 'FAIL'))
  const say = pass ? (s) => out.print(s) : (s) => out.result(s)
  say(`${word}  ${sentence}`)
  if (report.problems.length) {
    say(out.paint('bold', 'Problems'))
    for (const p of report.problems.slice(0, MAX_PROBLEMS)) say(`  ${out.paint('red', '✗')} ${p.message}`)
    if (report.problems.length > MAX_PROBLEMS) say(`  …and ${formatCount(report.problems.length - MAX_PROBLEMS)} more (every one is in the report: --report or --json).`)
  }
  if (report.forReview.length) {
    say(out.paint('bold', report.strict ? 'For review (failures in strict mode)' : 'For review (recorded, not failures)'))
    for (const g of report.forReview) {
      say(`  ${out.paint('yellow', '!')} ${g.message}`)
      for (const x of g.items.slice(0, MAX_ITEMS)) say(`      ${x}`)
      if (g.items.length > MAX_ITEMS) say(`      …and ${formatCount(g.items.length - MAX_ITEMS)} more`)
    }
  }
  if (report.notes.length) {
    const sayN = report.strict ? say : (s) => out.print(s)
    sayN(out.paint('bold', report.strict ? 'Notes (failures in strict mode)' : 'Notes (not failures)'))
    for (const n of report.notes) {
      sayN(`  ${out.paint('yellow', '•')} ${n.message}`)
      for (const x of n.items.slice(0, MAX_ITEMS)) sayN(`      ${x}`)
      if (n.items.length > MAX_ITEMS) sayN(`      …and ${formatCount(n.items.length - MAX_ITEMS)} more`)
    }
  }
  for (const L of report.ledgers) {
    out.print(`${out.paint('dim', 'Ledger ')}  ${L.ledgerPath || L.label}: ${L.role}, ${plural(L.records, 'record', 'records')}${L.station ? `, station ${L.station}` : ''}${L.keyId ? `, key id ${L.keyId}` : ''}${L.head ? `, head ${formatHead(L.head)}` : ''} (${L.verdict})`)
  }
  const parts = [`${c.match} match`]
  if (c.changed) parts.push(`${c.changed} changed`)
  if (c.missing) parts.push(`${c.missing} missing`)
  if (c.removed) parts.push(`${c.removed} removed (recorded)`)
  if (c.notChecked) parts.push(`${c.notChecked} not checked`)
  if (c.excluded) parts.push(`${c.excluded} left out of the audit`)
  out.print(`${out.paint('dim', 'Files  ')}  ${plural(c.sealed, 'file', 'files')} sealed: ${parts.join(', ')}${c.notSealed ? `; ${plural(c.notSealed, 'file', 'files')} not sealed` : ''}; read ${plural(c.filesRead, 'file', 'files')} (${formatBytes(c.bytesRead)})`)
  if (c.steps) {
    out.print(`${out.paint('dim', 'Steps  ')}  ${plural(c.steps, 'agent step', 'agent steps')}: inputs ${c.measuredInputs} measured, ${c.derivedInputs} derived, ${c.untracedInputs} untraced; ${c.stepsApproved} approved, ${c.stepsQuestion} questioned, ${c.stepsRejected} rejected, ${c.stepsAwaiting} awaiting review`)
  }
  if (c.pinsChecked) { const bad = (c.pinFails || 0) + (c.pinsMissing || 0); out.print(`${out.paint('dim', 'Pins   ')}  ${plural(c.pinsChecked, 'pin line', 'pin lines')} checked${bad ? `, ${bad} not matching` : ', all matching'}`) }
  for (const [what, file] of written) out.print(`${out.paint('dim', what === 'report' ? 'Report ' : 'JSON   ')}  ${file}`)
}

return { readFolder, ledgersOf, auditLedgers, readPinFile, runAudit, exitOf }
})()

// ---------------------------------------------------------------------------------------------- agent/src/steps.mjs
const __iqc_steps = (() => {
// iqc record, iqc trace and iqc review: an agent step recorded in the agent's own ledger (what it read and wrote, by
// SHA-256), the trace of a file's bytes back to measurements, and a reviewer's sign-off in the reviewer's own ledger.
// The records are core's (planStep, planReview); the trace is core's auditMany (lab.mjs). The MCP server (mcp.mjs) uses
// the same functions.
const { lstatSync, writeFileSync } = __node_fs
const { resolve, join, relative, isAbsolute, sep, basename } = __node_path
const { planStep, planReview, parseRef, encodePath, formatBytes, DECISIONS } = __core
const { UserError, EXIT_OK, EXIT_USAGE, EXIT_REVIEW, plural } = __iqc_util
const { dataFolder, locate, confinedFile, displayPath, relPathOrNull, refuseLinkedLedger } = __iqc_paths
const { acquireLock } = __iqc_lock
const { ensureDir, ensureReadme } = __iqc_ledger
const { openForWriting, pinFileFor } = __iqc_session
const { hashFile } = __iqc_scan
const { labLedgers, traceRefs, stateData, treeLines, LedgerCache } = __iqc_lab

const AGENT_README_TEXT = `Immutable QC: the record of what an agent did in this folder
=============================================================

This folder (ImmutableQC) is kept by the Immutable QC agent (iqc record, or the
iqc mcp server an AI agent calls). Each step record names the files the step
read and wrote, by SHA-256 fingerprint and size, and what the step did; each
record is signed and linked to the one before it.

  ledger.jsonl  One record per line.
  README.txt    This note.
  agent.lock    Present only while iqc is writing to the ledger.

Do not edit, rename, move or delete this folder or anything in it. Any edit to
the ledger shows in an audit. Keep it with the folder around it, and audit the
whole lab folder together (the instrument folders, this one and the reviewers'
*.ledger.jsonl files): the audit traces each step's inputs back to the files
the instruments sealed.

  In a browser: open https://immutableqc.com/app/ and drop the lab folder.
  On the command line, with Node.js 22 or later and iqc.mjs:

      node iqc.mjs audit "<the lab folder>"
`

const inside = (dir, abs) => { const r = relative(dir, abs); return !!r && r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r) }

// A file's reference for a step: {path (stored form), sha256, bytes, abs}
async function refOf(file) {
  let r
  try {
    r = await hashFile(file.abs)
  } catch (e) {
    throw new UserError(`Cannot read ${file.abs} (${e.code || e.message}).`, EXIT_USAGE)
  }
  return { path: file.path, sha256: r.sha256, bytes: r.bytes, abs: file.abs }
}

// --in-ref <sha256>:<bytes>:<label>: an input that is not on disk (core's reference form)
function inRef(text) {
  try {
    const r = parseRef(String(text))
    return { path: r.path, sha256: r.sha256, bytes: Number(r.bytes) }
  } catch (e) {
    throw new UserError(`--in-ref ${JSON.stringify(text)} is not a file reference: ${e.message} A reference is written <sha256, 64 hex>:<bytes>:<label>.`, EXIT_USAGE)
  }
}

// For a file inside the folder of a ledger that seals files: whether its bytes are those of its latest seal there.
// -> null (in no such folder) | {ledger, path, state: 'matches its seal' | 'changed since it was sealed' | 'recorded removed'
//    | 'not sealed', record?}
function sealedHere(ledgers, abs, sha256) {
  let best = null
  for (const L of ledgers) {
    if (!L.rootAbs || !L.verified || !L.verified.kinds || !L.verified.kinds.file) continue
    if (!inside(L.rootAbs, abs)) continue
    if (!best || inside(best.rootAbs, L.rootAbs)) best = L
  }
  if (!best) return null
  const p = relPathOrNull(best.rootAbs, abs)
  const e = p ? best.verified.files.get(p) : null
  if (!e) return { ledger: best.label, path: p, state: 'not sealed' }
  const l = e.latest
  if (l.kind === 'file-removed') return { ledger: best.label, path: p, state: 'recorded removed', record: l.n }
  return { ledger: best.label, path: p, state: l.sha256 === sha256 ? 'matches its seal' : 'changed since it was sealed', record: l.n }
}

// Each file's trace state, for check_inputs and iqc record: [{path, sha256, bytes, state, …, sealedHere?}]
// trust: {stationKeys, reviewerKeys} (key id lists from --station-key and --reviewer-key): which ledgers count as measuring
const trustOf = (opts) => ({ stationKeys: opts['station-key'] || [], reviewerKeys: opts['reviewer-key'] || [] })

async function traceFiles(ledgers, refs, trust = {}) {
  if (!refs.length) return { files: [], report: null, lineage: null, notes: [] }
  const t = await traceRefs(ledgers, refs.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })), trust)
  const files = refs.map((r, k) => {
    const d = stateData(t.report, t.inputs[k])
    const o = { path: displayPath(r.path), sha256: r.sha256, bytes: r.bytes, ...d }
    if (r.abs) {
      const h = sealedHere(ledgers, r.abs, r.sha256)
      if (h) {
        o.sealedHere = h
        if (h.state === 'changed since it was sealed') o.text += `; ${h.ledger} sealed ${displayPath(h.path)} with other bytes (record ${h.record}): it changed since it was sealed`
      }
    }
    return o
  })
  return { files, report: t.report, lineage: t.lineage, notes: t.notes }
}

// Appends one step record and traces its inputs. w: {root, loc, appender, key, station, cache, searchDirs, out}
async function recordStep(w, { actor, tool, action, inputs, outputs }) {
  const item = planStep({ station: w.station, actor, tool, action, inputs: inputs.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })), outputs: outputs.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })) })
  // the inputs are traced before the step is appended, so an input is never traced to this step's own output
  await w.appender.sync()
  const own = { abs: w.loc.ledgerPath, rootAbs: w.root, rel: w.loc.shown, root: '' }
  const ledgers = await labLedgers(w.searchDirs, { extra: [own], cache: w.cache })
  const { files, lineage, notes } = await traceFiles(ledgers, inputs, w.trust)
  const [rec] = await w.appender.append([item], w.key.privateKey)
  const v = w.appender.v
  const untraced = files.filter((f) => f.state === 'untraced').length
  const noInputs = inputs.length === 0
  // a derived input can still rest on an untraced one, or on a step that recorded no inputs: core's summary says
  const resting = !untraced && !noInputs && lineage && !lineage.tracesToMeasured
  return {
    ledger: { path: w.loc.ledgerPath, ledgerId: v.header.ledgerId, station: v.header.station, keyId: v.keyId },
    record: rec.n, link: rec.h, reference: `${v.header.ledgerId}:${rec.n}:${rec.h}`,
    actor: item.f.actor, tool: item.f.tool, action: item.f.action, at: item.f.at,
    inputs: files, outputs: outputs.map((o) => ({ path: displayPath(o.path), sha256: o.sha256, bytes: o.bytes })),
    untracedInputs: untraced, noInputs, ...(notes.length ? { notes } : {}),
    ...(untraced ? { warning: `${plural(untraced, 'input matches', 'inputs match')} no sealed measurement and no recorded step output: the step is recorded, and an audit lists it for review. Tell the person before relying on its result.` }
      : noInputs ? { warning: 'The step names no inputs, so its outputs trace to nothing measured: the step is recorded, and an audit lists it for review. Name every file the step read. Tell the person before relying on its result.' }
      : resting ? { warning: `Not every input traces back to a measurement (${lineage.sentence}): the step is recorded, and an audit lists it for review. Tell the person before relying on its result.` } : {}),
  }
}

// the field rules (core's), before anything is read or written: a plain sentence on a usage error
function checkStepFields({ actor, tool, action, station = 'station' }) {
  try {
    planStep({ station, actor, tool, action, inputs: [], outputs: [{ path: 'x', sha256: '0'.repeat(64), bytes: 0 }] })
  } catch (e) {
    throw new UserError(e.message.replace(/^Not a valid step record: /, 'The step cannot be recorded: '), EXIT_USAGE)
  }
}

function writeJson(opts, data, stdout) {
  if (!opts.json) return
  const text = JSON.stringify(data, null, 2) + '\n'
  if (opts.json === '-') { stdout.write(text); return }
  try { writeFileSync(resolve(opts.json), text) } catch (e) { throw new UserError(`Cannot write the JSON to ${resolve(opts.json)} (${e.code || e.message}).`, EXIT_USAGE) }
}

function searchDirsOf(opts, def) {
  const list = (opts.search && opts.search.length ? opts.search : [def]).map((d) => resolve(d))
  for (const d of list) {
    let st
    try { st = lstatSync(d) } catch { throw new UserError(`--search ${d}: no folder there.`, EXIT_USAGE) }
    if (!st.isDirectory()) throw new UserError(`--search ${d} is not a folder.`, EXIT_USAGE)
  }
  return list
}

// ------------------------------------------------------------------------------------------------------ iqc record
async function runRecord({ opts, out, stdout }) {
  const root = dataFolder(opts.root == null ? '.' : opts.root)
  const loc = locate(root, opts.ledger)
  refuseLinkedLedger(loc)
  checkStepFields({ actor: opts.actor, tool: opts.tool, action: opts.action, station: opts.station })
  const pin = pinFileFor(opts, out, loc)
  const searchDirs = searchDirsOf(opts, root)
  const cwd = process.cwd()
  const inputs = []
  for (const p of opts.in || []) inputs.push(await refOf(confinedFile(root, p, { base: cwd, what: 'input', own: loc.own })))
  for (const t of opts['in-ref'] || []) inputs.push(inRef(t))
  const outputs = []
  for (const p of opts.out) outputs.push(await refOf(confinedFile(root, p, { base: cwd, what: 'output', own: loc.own })))
  ensureDir(loc.dir)
  const lock = acquireLock(loc.lockPath, { command: 'record', out })
  let r, open
  try {
    open = await openForWriting(loc, opts, out, { pin, role: 'step' })
    if (loc.isDefault) ensureReadme(loc.readmePath, AGENT_README_TEXT)
    r = await recordStep({ root, loc, ...open, cache: new LedgerCache(), searchDirs, out, trust: trustOf(opts) }, { actor: opts.actor, tool: opts.tool, action: opts.action, inputs, outputs })
  } finally {
    lock.release()
  }
  if (open.created) {
    out.print(`New ledger ${loc.shown} (ledger id ${r.ledger.ledgerId}, station ${r.ledger.station}).`)
    if (open.key.created) out.print(`New signing key ${open.key.keyId}, saved to ${open.key.file}\n  Keep a backup of that file: it is needed to add records to this ledger (never to audit it).`)
  }
  out.print(`Recorded step ${r.record} in ${loc.shown}: ${r.actor}${r.tool !== '-' ? ` (${r.tool})` : ''}: ${r.action}`)
  out.print(`  reference ${r.reference}`)
  for (const f of r.inputs) out.event(f.state === 'untraced' ? 'untraced' : f.state, f.state === 'untraced' ? 'yellow' : f.state === 'measured' ? 'green' : 'cyan', `${f.path}  ${formatBytes(f.bytes)}  ${f.sha256.slice(0, 8)}…  ${f.text.replace(/^(?:measured|derived|untraced): /, '')}`)
  for (const f of r.outputs) out.event('wrote', 'blue', `${f.path}  ${formatBytes(f.bytes)}  ${f.sha256.slice(0, 8)}…`)
  if (r.warning) out.warn(r.warning)
  for (const n of r.notes || []) out.note(n)
  writeJson(opts, r, stdout)
  return EXIT_OK
}

// ------------------------------------------------------------------------------------------------------- iqc trace
async function traceOne(ledgers, file, trust = {}) {
  const ref = await refOf(file)
  const t = await traceRefs(ledgers, [{ path: ref.path, sha256: ref.sha256, bytes: ref.bytes }], trust)
  const x = t.inputs[0]
  // core's complete summary decides; the tree is only for showing (it is cut at 200 nodes, and at 50,000 in all)
  const lin = t.lineage
  const traces = !!x && x.state !== 'untraced' && lin.tracesToMeasured
  const d = stateData(t.report, x)
  const here = sealedHere(ledgers, ref.abs, ref.sha256)
  const why = [lin.untraced ? `${plural(lin.untraced, 'input', 'inputs')} nothing measured` : '', lin.cycle ? 'a cycle of steps' : '', lin.empty ? 'a step on the way recorded no inputs' : ''].filter(Boolean).join(', ')
  const sentence = !x || x.state === 'untraced' ? 'Untraced: these bytes match no sealed measurement and no recorded agent step output.'
    : x.state === 'measured' ? `Measured: ${d.text.replace(/^measured: /, '')}.`
    : traces ? `Derived: it traces to ${plural(lin.measured, 'measured file', 'measured files')}${lin.over ? ' or more' : ''}.`
    : `Derived, but not every input on the way traces to a measurement: ${why || 'nothing measured on the way'}.`
  return {
    path: displayPath(ref.path), sha256: ref.sha256, bytes: ref.bytes, ...d, tracesToMeasured: traces, measuredFiles: x && x.state === 'untraced' ? 0 : lin.measured, untracedInputs: lin.untraced,
    noInputsOnTheWay: !!lin.empty, ...(lin.cycle ? { cycle: true } : {}), ...(t.notes.length && x && x.state !== 'untraced' ? { notes: t.notes } : {}),
    ...(here ? { sealedHere: here } : {}), sentence, tree: x ? x.tree : null, lines: x && x.tree ? treeLines(t.report, x.tree) : [],
  }
}

async function runTrace({ file, opts, out, stdout }) {
  const cwd = process.cwd()
  const abs = resolve(cwd, file)
  let st
  try { st = lstatSync(abs) } catch (e) { throw new UserError(e.code === 'ENOENT' ? `No file at ${abs}.` : `Cannot look at ${abs} (${e.code || e.message}).`, EXIT_USAGE) }
  if (st.isSymbolicLink()) throw new UserError(`${abs} is a symbolic link: links are never followed. Trace the file itself.`, EXIT_USAGE)
  if (!st.isFile()) throw new UserError(`${abs} is not a file.`, EXIT_USAGE)
  const rel = relative(cwd, abs)
  const raw = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : basename(abs)
  let path
  try { path = encodePath(raw) } catch { path = 'file' }
  const searchDirs = searchDirsOf(opts, cwd)
  const ledgers = await labLedgers(searchDirs)
  const r = await traceOne(ledgers, { abs, path }, trustOf(opts))
  out.result(`${r.path}  ${formatBytes(r.bytes)}  ${r.sha256}`)
  out.print(r.sentence)
  if (r.sealedHere) out.print(`In ${r.sealedHere.ledger}: ${r.sealedHere.state}${r.sealedHere.record ? ` (record ${r.sealedHere.record})` : ''}.`)
  if (r.state === 'derived') for (const l of r.lines.slice(1)) out.print(l)
  for (const n of r.notes || []) out.print(n)
  out.print(`Searched ${plural(ledgers.length, 'ledger', 'ledgers')} under ${searchDirs.join(', ')}.`)
  const { lines, ...data } = r
  writeJson(opts, data, stdout)
  return r.state === 'measured' || r.tracesToMeasured ? EXIT_OK : EXIT_REVIEW
}

// ------------------------------------------------------------------------------------------------------ iqc review
const SUBJECT = /^([0-9a-fA-F]{32}):(0|[1-9][0-9]*)(?::([0-9a-fA-F]{64}))?$/

// a reviewer's name as a file name: "J. Rivera" -> j-rivera
function reviewerSlug(name) {
  const s = String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return s || 'reviewer'
}

async function runReview({ subjects, opts, out, stdout }) {
  if (!DECISIONS.includes(opts.decision)) throw new UserError(`--decision ${JSON.stringify(opts.decision)}: the decision is one of ${DECISIONS.join(', ')}.`, EXIT_USAGE)
  try {
    planReview({ station: opts.station || 'station', reviewer: opts.reviewer, subjects: [{ ledgerId: '0'.repeat(32), n: 1, h: '0'.repeat(64) }], decision: opts.decision, note: opts.note })
  } catch (e) {
    throw new UserError(e.message.replace(/^Not a valid review record: /, 'The review cannot be recorded: '), EXIT_USAGE)
  }
  const wanted = subjects.map((t) => {
    const m = SUBJECT.exec(String(t).trim())
    if (!m) throw new UserError(`${JSON.stringify(t)} is not a record reference. Write <ledger id, 32 hex>:<record number>, or <ledger id>:<record number>:<link, 64 hex> (iqc record prints it).`, EXIT_USAGE)
    return { ledgerId: m[1].toLowerCase(), n: Number(m[2]), h: m[3] ? m[3].toLowerCase() : null, text: t }
  })
  const cwd = process.cwd()
  const searchDirs = searchDirsOf(opts, cwd)
  const ledgerFile = opts.ledger ? resolve(opts.ledger) : join(cwd, `${reviewerSlug(opts.reviewer)}.ledger.jsonl`)
  const loc = locate(cwd, ledgerFile)
  const pin = pinFileFor(opts, out, loc)
  const ledgers = await labLedgers(searchDirs)
  // each ledger id resolves to its longest copy, not to an older backup that is found first (N1)
  const byId = new Map()
  for (const L of ledgers) {
    if (!L.verified.header) continue
    const o = byId.get(L.verified.header.ledgerId)
    if (!o || L.verified.goodCount > o.verified.goodCount) byId.set(L.verified.header.ledgerId, L)
  }
  const resolved = []
  for (const w of wanted) {
    if (w.n === 0) throw new UserError(`${w.text}: record 0 is the ledger's header; name a record (1 or more).`, EXIT_USAGE)
    const L = byId.get(w.ledgerId)
    if (!L) {
      if (!w.h) throw new UserError(`Ledger ${w.ledgerId} is not under ${searchDirs.join(', ')}, so record ${w.n}'s link cannot be read. Give --search <the folder that holds it>, or the full reference <ledger id>:<n>:<link>.`, EXIT_USAGE)
      out.warn(`Ledger ${w.ledgerId} is not under ${searchDirs.join(', ')}: record ${w.n} is signed off as given, with link ${w.h.slice(0, 12)}…, unchecked.`)
      resolved.push({ ledgerId: w.ledgerId, n: w.n, h: w.h, what: 'a record of a ledger not found' })
      continue
    }
    const v = L.verified
    if (w.n > v.goodCount) {
      throw new UserError(w.n > v.recordCount ? `${L.label} has no record ${w.n} (it has ${plural(v.recordCount, 'record', 'records')}). Nothing was written.` : `${L.label} does not verify up to record ${w.n}: a broken ledger's records are not signed off. Run iqc audit. Nothing was written.`)
    }
    const rec = v.records[w.n - 1]
    if (w.h && w.h !== rec.h) throw new UserError(`Record ${w.n} of ${L.label} has the link ${rec.h}, not ${w.h}: it is not the record that reference named (the ledger was rewritten, or the reference is wrong). Nothing was written.`)
    const what = rec.kind === 'step' ? `agent step: ${rec.f.actor}: ${rec.f.action}` : rec.kind === 'file' ? `file ${displayPath(rec.f.path)} as sealed on ${rec.f.station}` : rec.kind === 'file-removed' ? `removal of ${displayPath(rec.f.path)}` : `${rec.kind} record`
    if (rec.kind === 'session') out.warn(`Record ${w.n} of ${L.label} is a session record (${rec.f.event}), not an agent step or a file.`)
    resolved.push({ ledgerId: w.ledgerId, n: w.n, h: rec.h, what, ledger: L.label })
  }
  ensureDir(loc.dir)
  const lock = acquireLock(loc.lockPath, { command: 'review', out })
  let rec, open
  try {
    open = await openForWriting(loc, opts, out, { pin, role: 'review' })
    const item = planReview({ station: open.station, reviewer: opts.reviewer, subjects: resolved.map(({ ledgerId, n, h }) => ({ ledgerId, n, h })), decision: opts.decision, note: opts.note })
    await open.appender.sync()
    ;[rec] = await open.appender.append([item], open.key.privateKey)
  } finally {
    lock.release()
  }
  const v = open.appender.v
  if (open.created) {
    out.print(`New reviewer ledger ${loc.shown} (ledger id ${v.header.ledgerId}, station ${v.header.station}).`)
    if (open.key.created) out.print(`New signing key ${open.key.keyId}, saved to ${open.key.file}\n  The key identifies whoever holds it on this computer, not a person.`)
  }
  out.print(`Recorded review ${rec.n} in ${loc.shown}: ${opts.decision} by ${rec.f.reviewer}, on ${plural(resolved.length, 'record', 'records')}${rec.f.note !== '-' ? ` ("${rec.f.note}")` : ''}`)
  for (const s of resolved) out.print(`  ${s.ledgerId}:${s.n}  ${s.what}`)
  out.print('Keep this ledger with the lab folder: an audit of the folder finds every *.ledger.jsonl file in it.')
  writeJson(opts, { ledger: { path: loc.ledgerPath, ledgerId: v.header.ledgerId, station: v.header.station, keyId: v.keyId }, record: rec.n, link: rec.h, reviewer: rec.f.reviewer, decision: rec.f.decision, note: rec.f.note === '-' ? '' : rec.f.note, at: rec.f.at, subjects: resolved }, stdout)
  return EXIT_OK
}

return { AGENT_README_TEXT, refOf, inRef, sealedHere, trustOf, traceFiles, recordStep, searchDirsOf, runRecord, traceOne, runTrace, reviewerSlug, runReview }
})()

// ---------------------------------------------------------------------------------------------- agent/src/mcp.mjs
const __iqc_mcp = (() => {
// iqc mcp: a Model Context Protocol server on standard input and output, for an AI agent to call. It records the
// agent's steps (what it read and wrote, by SHA-256) in the agent's own ledger and answers where a file's bytes came
// from. No dependency: JSON-RPC 2.0, one message per line. Standard output carries protocol messages only; every
// human line goes to standard error.
//
// Versions: 2026-07-28 (no handshake: each request names its version and the client's capabilities in _meta;
// server/discover), and the handshake versions 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05 (initialize, then
// notifications/initialized; ping). Structured tool results (structuredContent, outputSchema) from 2025-06-18.
const { AGENT, AGENT_VERSION, UserError, EXIT_OK, plural } = __iqc_util
const { resolve } = __node_path
const { dataFolder, locate, confinedFile, refuseLinkedLedger } = __iqc_paths
const { acquireLock } = __iqc_lock
const { ensureDir, ensureReadme } = __iqc_ledger
const { openForWriting, pinFileFor } = __iqc_session
const { LedgerCache, labLedgers } = __iqc_lab
const { refOf, inRef, traceFiles, recordStep, traceOne, trustOf, AGENT_README_TEXT, searchDirsOf } = __iqc_steps
const { ledgersOf, auditLedgers, readPinFile } = __iqc_audit
const { planStep } = __core

const MODERN_VERSIONS = Object.freeze(['2026-07-28'])
const LEGACY_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])
const SUPPORTED_VERSIONS = Object.freeze([...MODERN_VERSIONS, ...LEGACY_VERSIONS])
const META_VERSION = 'io.modelcontextprotocol/protocolVersion'
const META_CAPS = 'io.modelcontextprotocol/clientCapabilities'
const META_SERVER = 'io.modelcontextprotocol/serverInfo'
const SERVER_INFO = Object.freeze({ name: 'iqc', title: 'Immutable QC agent', version: AGENT_VERSION })
const MAX_LINE = 8 * 1024 * 1024
const MAX_PATHS = 1000

const E = Object.freeze({ PARSE: -32700, INVALID_REQUEST: -32600, METHOD: -32601, PARAMS: -32602, INTERNAL: -32603, VERSION: -32022 })

// What a client loads at the start of a session (one client cuts it at 4,096 characters, so it stays well under). It
// opens with the words an agent or a tool search looks for, then the loop, what to do with an untraced or changed
// input, and the folders this server was started with.
const INSTRUCTIONS_MAX = 4096
function instructionsFor({ root, searchDirs }) {
  const s = [
    'Immutable QC: tamper-evident records for lab instrument files and AI agent steps, kept on this computer; it never uses the network.',
    'Before you use lab files (instrument exports, data files) as inputs, call check_inputs: each file is measured (a station\'s ledger sealed these exact bytes), derived (a recorded agent step wrote them) or untraced (neither), and a sealed file that changed after it was sealed is flagged.',
    'If an input is untraced or changed, tell the person before you rely on it; do not carry on as if it were measured.',
    'After you write files, call record_step once per step, naming every file you read and every file you wrote, with one line on what you did: a step records only the files it names.',
    'Before you report a result, call trace on it, or audit_summary for the whole lab folder.',
    'A person signs off your steps (iqc review, or the review mode of the app at https://immutableqc.com/app/); there is no tool for you to approve your own.',
    `Paths are relative to the root folder (${root}) and must be inside it. Ledgers are looked for under: ${searchDirs.join(', ')}.`,
    'For a file outside the root, copy it into the root (the same bytes trace the same way), or name it in input_refs as <sha256>:<bytes>:<label>.',
    'Measured means a ledger that holds no agent steps sealed those bytes (or, when the server was started with --station-key, a ledger signed by a listed key): compare its keyId with your instruments\' keys. Each record is signed and linked to the one before it, in a ledger on this computer.',
  ].join(' ')
  return s.length <= INSTRUCTIONS_MAX ? s : s.slice(0, INSTRUCTIONS_MAX - 1) + '…'
}

const pathList = (what, min) => ({ type: 'array', items: { type: 'string', minLength: 1 }, minItems: min, maxItems: MAX_PATHS, description: what })
// which folders a result searched, and how many ledgers it found there (so an agent can tell an untraced file from a
// folder it was not given)
const searched = { type: 'object', properties: { folders: { type: 'array', items: { type: 'string' } }, ledgers: { type: 'number' } }, required: ['folders', 'ledgers'] }
const fileState = {
  type: 'object',
  properties: {
    path: { type: 'string' }, sha256: { type: 'string' }, bytes: { type: 'number' },
    state: { type: 'string', enum: ['measured', 'derived', 'untraced'] }, text: { type: 'string' },
    measured: { type: 'object' }, derived: { type: 'object' }, sealedHere: { type: 'object' }, changedAfterSeal: { type: 'boolean' },
  },
  required: ['path', 'sha256', 'bytes', 'state'],
}

const TOOLS = Object.freeze([
  {
    name: 'check_inputs',
    title: 'Check input files',
    description: 'Say, for each lab file, whether its exact bytes were sealed by a station\'s ledger (measured: an instrument station running iqc watch or iqc seal), written by a recorded agent step (derived), or neither (untraced), and whether a sealed file changed after it was sealed. A measured file names the sealing ledger\'s station and keyId. Call it before you use files as inputs, and tell the person about an untraced or changed one before relying on it. Says which folders it searched. Reads only.',
    inputSchema: { type: 'object', properties: { paths: pathList('Files to check, relative to the root folder.', 1) }, required: ['paths'], additionalProperties: false },
    outputSchema: { type: 'object', properties: { files: { type: 'array', items: fileState }, measured: { type: 'number' }, derived: { type: 'number' }, untraced: { type: 'number' }, changedSinceSealed: { type: 'number' }, searched }, required: ['files', 'measured', 'derived', 'untraced', 'searched'] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'record_step',
    title: 'Record a step',
    description: 'Record one step you took: the files you read (inputs), the files you wrote (outputs) and one line on what you did. Each file is stored by its SHA-256 fingerprint and size; a step records only the files it names. The record is signed and appended to the agent\'s ledger on this computer; it cannot be taken back, only reviewed by a person. The step is recorded even when an input is untraced: the result then carries a warning, and you should tell the person. Returns the record\'s reference and each input\'s trace.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', minLength: 1, maxLength: 500, description: 'What the step did, in one line (for example: "Averaged the six injections and wrote the summary").' },
        inputs: pathList('Files the step read, relative to the root folder. Name every one: a step with no inputs traces to nothing measured and is listed for review.', 0),
        outputs: pathList('Files the step wrote, relative to the root folder (at least one).', 1),
        input_refs: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: MAX_PATHS, description: 'Inputs that are not files under the root, each written <sha256>:<bytes>:<label>.' },
        actor: { type: 'string', minLength: 1, maxLength: 64, description: 'Who took the step (default: the server\'s --actor).' },
        tool: { type: 'string', minLength: 1, maxLength: 128, description: 'The program or model that took it (default: the server\'s --tool).' },
      },
      required: ['action', 'outputs'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        reference: { type: 'string' }, record: { type: 'number' }, link: { type: 'string' }, ledger: { type: 'object' }, actor: { type: 'string' }, tool: { type: 'string' },
        action: { type: 'string' }, at: { type: 'string' }, inputs: { type: 'array', items: fileState }, outputs: { type: 'array', items: { type: 'object' } }, untracedInputs: { type: 'number' }, noInputs: { type: 'boolean' }, warning: { type: 'string' },
      },
      required: ['reference', 'record', 'link', 'inputs', 'outputs', 'untracedInputs'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'trace',
    title: 'Trace a file',
    description: 'Trace one file\'s bytes back through the recorded agent steps to the files a station\'s ledger sealed, and say whether every branch ends in a measurement (tracesToMeasured). Says which folders it searched. Reads only.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', minLength: 1, description: 'The file, relative to the root folder.' } }, required: ['path'], additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, sha256: { type: 'string' }, bytes: { type: 'number' }, state: { type: 'string' }, tracesToMeasured: { type: 'boolean' }, measuredFiles: { type: 'number' }, untracedInputs: { type: 'number' }, noInputsOnTheWay: { type: 'boolean' }, sentence: { type: 'string' }, notes: { type: 'array', items: { type: 'string' } }, tree: {}, searched },
      required: ['path', 'sha256', 'state', 'tracesToMeasured', 'sentence', 'searched'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'audit_summary',
    title: 'Audit summary',
    description: 'Audit every ledger in the folders this server searches: each ledger checked whole, every sealed file read and compared, every step\'s inputs traced. Returns the verdict (pass, review or fail), its sentence, the problems and items for review, and which folders it searched. Reads only; it reads every file, so it can take a while on a large folder. A lab audit with agent steps needs the server to be started with --station-key (the instrument keys) to pass; otherwise it is the review item station-keys-not-listed.',
    inputSchema: { type: 'object', properties: { strict: { type: 'boolean', description: 'Count items for review and notes as failures.' } }, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: { verdict: { type: 'string', enum: ['pass', 'review', 'fail'] }, summary: { type: 'string' }, counts: { type: 'object' }, problems: { type: 'array', items: { type: 'string' } }, forReview: { type: 'array', items: { type: 'string' } }, notes: { type: 'array', items: { type: 'string' } }, ledgers: { type: 'array', items: { type: 'object' } }, searched },
      required: ['verdict', 'summary', 'counts', 'problems', 'forReview', 'notes', 'ledgers', 'searched'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
])

// the tool list as a version shows it: title and outputSchema from 2025-06-18, annotations from 2025-03-26
function toolsFor(version) {
  return TOOLS.map((t) => {
    const o = { name: t.name, description: t.description, inputSchema: t.inputSchema }
    if (version >= '2025-06-18') { o.title = t.title; o.outputSchema = t.outputSchema }
    if (version >= '2025-03-26') o.annotations = { title: t.title, ...t.annotations }
    return o
  })
}

// A small check of tool arguments against the input schemas above (the subset they use). -> null | a sentence
function argsProblem(schema, args) {
  if (args === undefined) args = {}
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'The arguments must be a JSON object.'
  for (const k of Object.keys(args)) if (!schema.properties[k]) return `Unknown argument "${k}". This tool takes: ${Object.keys(schema.properties).join(', ')}.`
  for (const k of schema.required || []) if (args[k] === undefined) return `The argument "${k}" is missing.`
  for (const [k, s] of Object.entries(schema.properties)) {
    const v = args[k]
    if (v === undefined) continue
    if (s.type === 'string') {
      if (typeof v !== 'string') return `"${k}" must be text.`
      if (s.minLength && v.length < s.minLength) return `"${k}" is empty.`
      if (s.maxLength && [...v].length > s.maxLength) return `"${k}" is longer than ${s.maxLength} characters.`
    } else if (s.type === 'boolean') {
      if (typeof v !== 'boolean') return `"${k}" must be true or false.`
    } else if (s.type === 'array') {
      if (!Array.isArray(v)) return `"${k}" must be a list.`
      if (s.minItems && v.length < s.minItems) return `"${k}" needs at least ${s.minItems} ${s.minItems === 1 ? 'entry' : 'entries'}.`
      if (s.maxItems && v.length > s.maxItems) return `"${k}" holds more than ${s.maxItems} entries.`
      if (v.some((x) => typeof x !== 'string' || x === '')) return `Every entry of "${k}" must be non-empty text.`
    }
  }
  return null
}

class RpcError extends Error {
  constructor(code, message, data) { super(message); this.code = code; this.data = data }
}

const isId = (id) => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id))

// The server. `send(obj)` writes one message; `log(s)` a line on standard error.
class McpServer {
  constructor({ root, loc, searchDirs, open, opts, out, send }) {
    Object.assign(this, { root, loc, searchDirs, open, opts, out, send })
    this.trust = trustOf(opts)
    this.cache = new LedgerCache()
    this.legacy = null // the version agreed by initialize
    this.initialized = false
    this.actor = opts.actor || 'agent'
    this.tool = opts.tool || '-'
    this.instructions = instructionsFor({ root, searchDirs })
  }

  // one parsed message (or a parse error): the response object, or null for none
  async handle(msg) {
    if (Array.isArray(msg)) return this.error(null, E.INVALID_REQUEST, 'Batches are not supported: send one JSON-RPC message per line.')
    if (!msg || typeof msg !== 'object') return this.error(null, E.INVALID_REQUEST, 'A message must be a JSON-RPC 2.0 object.')
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id')
    const id = hasId && isId(msg.id) ? msg.id : null
    if (msg.jsonrpc !== '2.0') return this.error(id, E.INVALID_REQUEST, 'The message must carry "jsonrpc": "2.0".')
    if (typeof msg.method !== 'string') {
      if (hasId && ('result' in msg || 'error' in msg)) return null // a response: this server sends no requests
      return this.error(id, E.INVALID_REQUEST, 'A request must name its method.')
    }
    if (!hasId) { this.notification(msg); return null }
    if (!isId(msg.id)) return this.error(null, E.INVALID_REQUEST, 'A request id must be a string or a number.')
    if (msg.params !== undefined && (msg.params === null || typeof msg.params !== 'object' || Array.isArray(msg.params))) return this.error(id, E.INVALID_REQUEST, 'params must be an object.')
    try {
      return { jsonrpc: '2.0', id, result: await this.request(msg.method, msg.params || {}) }
    } catch (e) {
      if (e instanceof RpcError) return this.error(id, e.code, e.message, e.data)
      this.out.error(`Unexpected: ${e && e.message ? e.message : e}`)
      return this.error(id, E.INTERNAL, 'The server hit an error it did not expect; the details are on its standard error.')
    }
  }

  error(id, code, message, data) {
    return { jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } }
  }

  notification(msg) {
    if (msg.method === 'notifications/initialized') { if (this.legacy) this.initialized = true }
    // anything else (notifications/cancelled, progress) needs nothing: requests are answered in order
  }

  // which version a request uses: its _meta version (no handshake), else the one initialize agreed
  versionOf(method, params) {
    const meta = params._meta && typeof params._meta === 'object' ? params._meta : null
    if (meta && meta[META_VERSION] !== undefined) {
      const v = meta[META_VERSION]
      if (typeof v !== 'string' || !SUPPORTED_VERSIONS.includes(v)) throw new RpcError(E.VERSION, 'Unsupported protocol version', { supported: [...SUPPORTED_VERSIONS], requested: v })
      if (MODERN_VERSIONS.includes(v) && (!meta[META_CAPS] || typeof meta[META_CAPS] !== 'object' || Array.isArray(meta[META_CAPS]))) {
        throw new RpcError(E.PARAMS, `The request must carry its client capabilities in _meta["${META_CAPS}"] (an object, {} for none).`)
      }
      return { version: v, modern: MODERN_VERSIONS.includes(v) }
    }
    if (this.legacy) return { version: this.legacy, modern: false }
    if (method === 'ping') return { version: LEGACY_VERSIONS[0], modern: false }
    throw new RpcError(E.PARAMS, `Name the protocol version in _meta["${META_VERSION}"] (with _meta["${META_CAPS}"]), or send initialize first. Supported: ${SUPPORTED_VERSIONS.join(', ')}.`)
  }

  wrap(result, { modern, cache }) {
    if (!modern) return result
    const o = { resultType: 'complete', ...result, _meta: { ...(result._meta || {}), [META_SERVER]: { ...SERVER_INFO } } }
    if (cache) { o.ttlMs = cache; o.cacheScope = 'public' }
    return o
  }

  async request(method, params) {
    if (method === 'initialize') {
      if (this.legacy) throw new RpcError(E.INVALID_REQUEST, 'The server is already initialized; initialize is sent once.')
      const asked = params.protocolVersion
      if (typeof asked !== 'string') throw new RpcError(E.PARAMS, 'initialize needs protocolVersion (text).')
      this.legacy = LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0]
      const c = params.clientInfo && typeof params.clientInfo === 'object' ? params.clientInfo : null
      this.out.note(`MCP client ${c && typeof c.name === 'string' ? c.name : 'unnamed'} connected (protocol ${this.legacy}).`)
      const info = this.legacy >= '2025-06-18' ? { ...SERVER_INFO } : { name: SERVER_INFO.name, version: SERVER_INFO.version }
      return { protocolVersion: this.legacy, capabilities: { tools: { listChanged: false } }, serverInfo: info, instructions: this.instructions }
    }
    const era = this.versionOf(method, params)
    if (method === 'ping') {
      if (era.modern) throw new RpcError(E.METHOD, 'ping is not a method of protocol 2026-07-28.')
      return {}
    }
    if (method === 'server/discover') {
      return this.wrap({ supportedVersions: [...SUPPORTED_VERSIONS], capabilities: { tools: { listChanged: false } }, instructions: this.instructions }, { modern: true, cache: 3600000 })
    }
    if (method === 'tools/list') {
      if (params.cursor !== undefined && typeof params.cursor !== 'string') throw new RpcError(E.PARAMS, 'cursor must be text.')
      if (params.cursor) throw new RpcError(E.PARAMS, 'There is one page of tools; that cursor is not one this server gave.')
      return this.wrap({ tools: toolsFor(era.version) }, { modern: era.modern, cache: 300000 })
    }
    if (method === 'tools/call') {
      const t = TOOLS.find((x) => x.name === params.name)
      if (typeof params.name !== 'string' || !t) throw new RpcError(E.PARAMS, `Unknown tool ${JSON.stringify(params.name)}. The tools are: ${TOOLS.map((x) => x.name).join(', ')}.`)
      return this.wrap(await this.call(t, params.arguments, era.version), { modern: era.modern })
    }
    throw new RpcError(E.METHOD, `Unknown method ${JSON.stringify(method)}.`)
  }

  async call(t, args, version) {
    const structured = version >= '2025-06-18'
    const fail = (text) => ({ content: [{ type: 'text', text }], isError: true })
    const why = argsProblem(t.inputSchema, args)
    if (why) return fail(why)
    let r
    try {
      r = await this[t.name](args || {})
    } catch (e) {
      if (e instanceof UserError) return fail(e.message)
      throw e
    }
    const content = [{ type: 'text', text: r.text }, { type: 'text', text: JSON.stringify(r.data) }]
    return structured ? { content, structuredContent: r.data } : { content }
  }

  file(p, what) { return confinedFile(this.root, p, { base: this.root, what, own: this.loc.own }) }
  ledgers(extra = true) {
    return labLedgers(this.searchDirs, { extra: extra ? [{ abs: this.loc.ledgerPath, rootAbs: this.root, rel: this.loc.shown, root: '' }] : [], cache: this.cache })
  }

  // which folders were searched and how many ledgers were found: a line for the text, and the data
  searched(n) {
    const s = { folders: [...this.searchDirs], ledgers: n }
    return { s, line: `Searched ${plural(n, 'ledger', 'ledgers')} under ${this.searchDirs.join(', ')}.` }
  }

  async check_inputs({ paths }) {
    const refs = []
    for (const p of paths) refs.push(await refOf(this.file(p, 'file')))
    const ledgers = await this.ledgers()
    const { files, notes } = await traceFiles(ledgers, refs, this.trust)
    const sr = this.searched(ledgers.length)
    const n = (s) => files.filter((f) => f.state === s).length
    const changed = files.filter((f) => f.sealedHere && f.sealedHere.state === 'changed since it was sealed').length
    const lines = files.map((f) => `${f.path}: ${f.text}`)
    const head = `${files.length === 1 ? '1 file' : `${files.length} files`}: ${n('measured')} measured, ${n('derived')} derived, ${n('untraced')} untraced${changed ? `; ${changed} changed since sealed` : ''}.`
    const tell = n('untraced') || changed ? ['Tell the person about each untraced or changed file before relying on it.'] : []
    return { text: [head, ...lines, ...tell, ...notes, sr.line].join('\n'), data: { files, measured: n('measured'), derived: n('derived'), untraced: n('untraced'), changedSinceSealed: changed, ...(notes.length ? { notes } : {}), searched: sr.s } }
  }

  async record_step({ action, inputs = [], outputs, input_refs = [], actor, tool }) {
    const who = actor || this.actor, prog = tool || this.tool
    try {
      planStep({ station: this.open.station, actor: who, tool: prog, action, inputs: [], outputs: [{ path: 'x', sha256: '0'.repeat(64), bytes: 0 }] })
    } catch (e) {
      throw new UserError(e.message.replace(/^Not a valid step record: /, 'The step cannot be recorded: '))
    }
    const ins = []
    for (const p of inputs) ins.push(await refOf(this.file(p, 'input')))
    for (const t of input_refs) ins.push(inRef(t))
    const outs = []
    for (const p of outputs) outs.push(await refOf(this.file(p, 'output')))
    const r = await recordStep({ root: this.root, loc: this.loc, ...this.open, cache: this.cache, searchDirs: this.searchDirs, out: this.out, trust: this.trust }, { actor: who, tool: prog, action, inputs: ins, outputs: outs })
    this.out.note(`Recorded step ${r.record}: ${r.actor}: ${r.action}`)
    const lines = [`Recorded step ${r.record} (reference ${r.reference}).`, ...r.inputs.map((f) => `input ${f.path}: ${f.text}`), ...r.outputs.map((f) => `output ${f.path}: ${f.sha256}`)]
    if (r.warning) lines.push(r.warning)
    return { text: lines.join('\n'), data: r }
  }

  async trace({ path }) {
    const f = this.file(path, 'file')
    const ledgers = await this.ledgers()
    const r = await traceOne(ledgers, f, this.trust)
    const { lines, ...data } = r
    const sr = this.searched(ledgers.length)
    return { text: [r.sentence, ...lines.slice(1), sr.line].join('\n'), data: { ...data, searched: sr.s } }
  }

  async audit_summary({ strict = false }) {
    const all = [], seen = new Set()
    const pinFile = this.opts['pin-file'] ? resolve(this.opts['pin-file']) : null
    for (const d of this.searchDirs) for (const e of await ledgersOf(d, [], { pinFile })) if (!seen.has(e.abs)) { seen.add(e.abs); all.push(e) }
    if (!seen.has(this.loc.ledgerPath)) all.push(...(await ledgersOf(this.root, [this.loc.ledgerPath], { pinFile })).filter((e) => !seen.has(e.abs)))
    if (!all.length) throw new UserError('There is no ledger in the folders this server searches.')
    let pinLines
    try { pinLines = readPinFile(this.opts['pin-file']) } catch { /* no pin line written yet */ }
    const report = await auditLedgers(all, { ...this.opts, strict, 'expect-head': null, 'expect-key': null }, { folder: this.searchDirs[0], pinLines })
    const msg = (x) => x.message
    const data = {
      verdict: report.verdict, summary: report.summary, counts: report.counts, problems: report.problems.map(msg), forReview: report.forReview.map(msg), notes: report.notes.map(msg),
      ledgers: report.ledgers.map((L) => ({ label: L.label, ledgerPath: L.ledgerPath, role: L.role, records: L.records, verdict: L.verdict })),
    }
    const sr = this.searched(all.length)
    data.searched = sr.s
    const lines = [report.summary, ...data.problems.map((s) => `problem: ${s}`), ...data.forReview.map((s) => `for review: ${s}`), sr.line]
    return { text: lines.join('\n'), data }
  }
}

// iqc mcp: holds the ledger's lock for as long as it runs, between an mcp-started and an mcp-stopped record.
async function runMcp({ opts, out, stdout, stdin = process.stdin, signals = process }) {
  const root = dataFolder(opts.root == null ? '.' : opts.root)
  const loc = locate(root, opts.ledger)
  refuseLinkedLedger(loc)
  const pin = pinFileFor(opts, out, loc)
  const searchDirs = searchDirsOf(opts, root)
  ensureDir(loc.dir)
  const lock = acquireLock(loc.lockPath, { command: 'mcp', out })
  let open
  try {
    open = await openForWriting(loc, opts, out, { pin, role: 'step' })
    if (loc.isDefault) ensureReadme(loc.readmePath, AGENT_README_TEXT)
    await open.appender.append([{ kind: 'session', f: { station: open.station, event: 'mcp-started', at: new Date().toISOString(), agent: AGENT } }], open.key.privateKey)
  } catch (e) {
    lock.release()
    throw e
  }
  if (open.created) out.note(`New ledger ${loc.ledgerPath} (station ${open.station}).${open.key.created ? ` New signing key ${open.key.keyId}, saved to ${open.key.file}; keep a backup of it.` : ''}`)
  out.note(`iqc mcp: serving on standard input and output. Root ${root}; ledger ${loc.ledgerPath}; protocol versions ${SUPPORTED_VERSIONS.join(', ')}.`)

  let broken = false
  const send = (obj) => {
    if (broken) return
    try { stdout.write(JSON.stringify(obj) + '\n') } catch { broken = true }
  }
  if (stdout.on) stdout.on('error', () => { broken = true })
  const server = new McpServer({ root, loc, searchDirs, open, opts, out, send })

  return await new Promise((resolveRun) => {
    let buf = '', chain = Promise.resolve(), stopping = false, skipping = false
    const enqueue = (line) => {
      chain = chain.then(async () => {
        let msg
        try { msg = JSON.parse(line) } catch { send(server.error(null, E.PARSE, 'Not valid JSON.')); return }
        const res = await server.handle(msg)
        if (res) send(res)
      })
    }
    const onData = (chunk) => {
      buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (skipping) { skipping = false; continue }
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line.trim()) enqueue(line)
      }
      if (buf.length > MAX_LINE) {
        buf = ''
        skipping = true
        chain = chain.then(() => send(server.error(null, E.INVALID_REQUEST, `A message longer than ${MAX_LINE} bytes is not read.`)))
      }
    }
    const stop = async (why) => {
      if (stopping) return
      stopping = true
      stdin.removeListener('data', onData)
      if (buf.trim() && !skipping) enqueue(buf.replace(/\r$/, ''))
      buf = ''
      for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) signals.removeListener(s, onSignal)
      try { await chain } catch { /* answered */ }
      let code = EXIT_OK
      try {
        await open.appender.sync()
        await open.appender.append([{ kind: 'session', f: { station: open.station, event: 'mcp-stopped', at: new Date().toISOString(), agent: AGENT } }], open.key.privateKey)
      } catch (e) {
        out.error(`Could not write the mcp-stopped record: ${e.message}`)
        code = e instanceof UserError ? e.exitCode : 1
      }
      lock.release()
      out.note(`iqc mcp: stopped (${why}).`)
      if (typeof stdin.pause === 'function') stdin.pause()
      resolveRun(code)
    }
    const onSignal = (s) => { stop(s) }
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) signals.on(s, onSignal)
    if (typeof stdin.setEncoding === 'function') stdin.setEncoding('utf8')
    stdin.on('data', onData)
    stdin.once('end', () => stop('standard input closed'))
    stdin.once('error', () => stop('standard input failed'))
    if (typeof stdin.resume === 'function') stdin.resume()
  })
}

return { MODERN_VERSIONS, LEGACY_VERSIONS, SUPPORTED_VERSIONS, E, INSTRUCTIONS_MAX, instructionsFor, TOOLS, toolsFor, argsProblem, McpServer, runMcp }
})()

// ---------------------------------------------------------------------------------------------- agent/src/info.mjs
const __iqc_info = (() => {
// iqc head and iqc status: read-only views of a ledger (no lock, nothing written).
const { existsSync } = __node_fs
const { resolve } = __node_path
const { formatHead, formatBytes, formatCount, ignoreMatcher, isNeverDataPath } = __core
const { EXIT_OK, EXIT_FAIL, pool, plural, whenUTC } = __iqc_util
const { dataFolder, locate, displayPath } = __iqc_paths
const { readLedgerSettled } = __iqc_ledger
const { peekLock, lockState, describeLock } = __iqc_lock
const { keyFileOf } = __iqc_keys
const { walk, outOfSight, hashFile } = __iqc_scan

const MAX_LIST = 20

function problemLines(v, out) {
  const p = v.problems
  out.error(`The ledger does not verify: ${p.length === 1 ? 'it has 1 problem' : `it has ${formatCount(p.length)} problems`}.`)
  for (const x of p.slice(0, 3)) out.error(`  ${x.message}`)
  if (p.length > 3) out.error(`  …and ${formatCount(p.length - 3)} more. Run iqc audit to see every problem.`)
  else out.error('Run iqc audit to see what each problem means.')
}

// iqc head: the head on standard output (n:h, nothing else), what it is on standard error.
async function runHead({ folder, opts, out }) {
  const root = dataFolder(folder)
  const loc = locate(root, opts.ledger)
  const { verified: v } = await readLedgerSettled(loc.ledgerPath, { agentRunning: () => lockState(peekLock(loc.lockPath)) === 'live' })
  if (!v.ok) {
    problemLines(v, out)
    out.error('No head is printed: pin a head only from a ledger that verifies.')
    return EXIT_FAIL
  }
  const head = formatHead(v.head)
  out.result(head)
  out.note(`Record ${v.head.n} of ledger ${v.header.ledgerId} (station ${v.header.station}, key id ${v.keyId}).`)
  out.note('Pin it somewhere else (an email, an ELN entry, a printout). A later audit shows whether the ledger was rewritten or cut short since:')
  // a name that could run as code in a shell is not copied into the line
  const q = (t) => (/^[\w.\\\/@%+=:,~-]+$/.test(t) ? t : /^[\w .\\\/@%+=:,~-]+$/.test(t) ? `"${t}"` : '<path>')
  out.note(`  iqc audit ${folder == null ? '.' : q(folder)}${opts.ledger ? ` --ledger ${q(opts.ledger)}` : ''} --expect-head ${v.header.ledgerId}:${head} --expect-key ${v.keyId}`)
  return EXIT_OK
}

// iqc status: the ledger, the key, the agent, the last session, and what changed since the last seal.
async function runStatus({ folder, opts, out }) {
  const root = dataFolder(folder)
  const loc = locate(root, opts.ledger)
  const label = (s) => out.paint('dim', s.padEnd(9))
  const lock = peekLock(loc.lockPath)
  const ls = lockState(lock)
  const r = await readLedgerSettled(loc.ledgerPath, { missingOk: true, agentRunning: () => ls === 'live' })
  out.print(`${label('Folder')}${root}`)
  if (!r) {
    out.print(`${label('Ledger')}none yet (it would be ${loc.ledgerPath})`)
    const ch = await changes(root, null, loc, opts)
    out.print(`${plural(ch.added.length, 'file', 'files')} (${formatBytes(ch.bytes)}) would be sealed by iqc seal or iqc watch.`)
    return EXIT_OK
  }
  const v = r.verified
  out.print(`${label('Ledger')}${loc.shown}: ${v.ok ? out.paint('green', 'intact') : out.paint('red', 'does not verify')}, ${plural(v.recordCount, 'record', 'records')}, ${formatBytes(r.bytes)}`)
  const H = v.header
  if (H && typeof H.station === 'string') out.print(`${label('Station')}${H.station}`)
  if (H && typeof H.keyId === 'string') {
    const kf = opts.key ? resolve(opts.key) : keyFileOf(H.keyId)
    out.print(`${label('Key')}${H.keyId}, ${existsSync(kf) ? `on this computer (${kf})` : `not on this computer (no ${kf}): needed to add records, not to audit`}`)
  }
  if (H && typeof H.createdAt === 'string') out.print(`${label('Created')}${whenUTC(H.createdAt)}`)
  if (v.head) out.print(`${label('Head')}${formatHead(v.head)}`)
  if (ls === 'live') out.print(`${label('Agent')}running (${describeLock(lock.info)})`)
  else if (ls === 'other-host') out.print(`${label('Agent')}a lock is held from another computer (${describeLock(lock.info)})`)
  else if (ls === 'stale' || ls === 'unreadable') out.print(`${label('Agent')}not running (a stale lock is left${lock.info ? ` from ${describeLock(lock.info)}` : ''}; the next agent takes it over)`)
  else out.print(`${label('Agent')}not running`)
  const s = v.sessions[v.sessions.length - 1]
  if (s) {
    let t
    if (s.type === 'scan') t = `seal at ${whenUTC(s.start)} (record ${s.startN}), ${plural(s.files, 'file record', 'file records')}`
    else if (s.stray) t = `a watch stop without a start (record ${s.stopN})`
    else {
      const end = s.open ? (ls === 'live' ? 'running now' : 'no stop record yet (it did not stop cleanly)') : s.clean ? `stopped ${whenUTC(s.stop)} (record ${s.stopN})` : `ended without a stop record (next start: record ${s.endedByN})`
      t = `watch started ${whenUTC(s.start)} (record ${s.startN}), ${end}, ${plural(s.files, 'file record', 'file records')}`
    }
    out.print(`${label('Last')}${t}`)
  }
  if (!v.ok) {
    problemLines(v, out)
    return EXIT_FAIL
  }
  const ch = await changes(root, v, loc, opts)
  const n = ch.added.length + ch.changed.length + ch.removed.length
  out.print(n ? `Since the last seal: ${ch.added.length} new, ${ch.changed.length} changed, ${ch.removed.length} removed; ${formatCount(ch.unchanged)} unchanged.`
    : `Nothing changed since the last seal (${plural(ch.unchanged, 'file', 'files')}).`)
  for (const [word, color, list] of [['new', 'green', ch.added], ['changed', 'yellow', ch.changed], ['removed', 'red', ch.removed]]) {
    for (const p of list.slice(0, MAX_LIST)) out.event(word, color, displayPath(p))
    if (list.length > MAX_LIST) out.print(`         …and ${formatCount(list.length - MAX_LIST)} more ${word}`)
  }
  if (ch.unread.length) out.print(`Could not read ${plural(ch.unread.length, 'file', 'files')} (open in another program, or no permission): ${ch.unread.slice(0, 5).map(displayPath).join(', ')}${ch.unread.length > 5 ? ', …' : ''}`)
  return EXIT_OK
}

// What a seal now would do, read-only: a file whose size and modification time match its last seal is unchanged;
// any other is read, and is changed only if its SHA-256 differs.
async function changes(root, v, loc, opts) {
  const ig = ignoreMatcher(opts.ignore)
  const w = await walk(root, { skip: (p) => loc.own.has(p) || ig(p) })
  const added = [], changed = [], removed = [], unread = []
  let unchanged = 0, bytes = 0
  const toRead = []
  for (const [p, e] of w.files) {
    const l = v && v.files.has(p) ? v.files.get(p).latest : null
    if (!l || l.kind !== 'file') { added.push(p); bytes += e.size; continue }
    if (String(e.size) === l.bytes && typeof l.modifiedAt === 'string' && Date.parse(l.modifiedAt) === Math.floor(e.mtimeMs)) { unchanged++; continue }
    toRead.push([p, e, l])
  }
  await pool(toRead, 4, async ([p, e, l]) => {
    try {
      const r = await hashFile(e.abs)
      if (r.sha256 === l.sha256) unchanged++
      else changed.push(p)
    } catch {
      unread.push(p)
    }
  })
  if (v) for (const e of v.files.values()) if (e.latest.kind === 'file' && !w.files.has(e.path) && !outOfSight(w, e.path) && !ig(e.path) && !isNeverDataPath(e.path) && !loc.own.has(e.path)) removed.push(e.path)
  const sort = (a) => a.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
  return { added: sort(added), changed: sort(changed), removed: sort(removed), unread: sort(unread), unchanged, bytes }
}

return { runHead, runStatus }
})()

// ---------------------------------------------------------------------------------------------- agent/src/cli.mjs
const __iqc_cli = (() => {
// iqc: the command line. run(argv) returns the exit code; it never throws for a mistake a person can fix (those are
// printed as one clear message, with a stack trace only when IQC_DEBUG=1).
const { AGENT_VERSION, UserError, EXIT_OK, EXIT_FAIL, EXIT_USAGE } = __iqc_util
const { parseArgs } = __iqc_args
const { Out } = __iqc_out
const { runSession } = __iqc_session
const { runAudit } = __iqc_audit
const { runRecord, runTrace, runReview } = __iqc_steps
const { runMcp, SUPPORTED_VERSIONS } = __iqc_mcp
const { runHead, runStatus } = __iqc_info

const HELP = `iqc ${AGENT_VERSION}: the Immutable QC agent. It seals every file in a folder as it is written,
records the steps an AI agent takes on files, and audits a lab folder against its ledgers.
Nothing is sent anywhere: iqc reads files and writes its ledgers; it never uses the network.

Usage:  node iqc.mjs <command> [folder] [options]

  watch  [folder]   Seal everything now, then keep sealing new, changed and removed files
                    until Ctrl+C.
  seal   [folder]   Seal once and exit (for a scheduler or a pipeline).
  audit  [folder]   Check every ledger in the folder and every file. Exit 0 pass, 3 review,
                    1 fail, 2 usage or read error.
                    --report <file.html>   write the audit report (one HTML file, prints well)
                    --json <file.json>     write the machine-readable report (- for the output)
                    --expect-head <ledger id>:<n>:<h>  fail unless record n's link is h (a head
                                           pinned earlier; iqc head prints it); repeatable
                    --expect-key <keyId>   the signing keys allowed (others fail); repeatable
                    --station-key <keyId>  a key allowed to measure; repeatable. Without it, a
                                           lab audit with agent steps cannot pass (review:
                                           station-keys-not-listed)
                    --reviewer-key <keyId> a key whose approvals count; repeatable
                    --allow-changes <glob> files whose recorded changes are expected; repeatable
                    --pin-file <file>      check the heads written there by watch or seal
                    --ledger <file>        a ledger kept elsewhere, audited against the folder
                    --strict               count items for review and notes as failures
  head   [folder]   Print the current head, to pin somewhere else (an email, an ELN entry,
                    a printout).
  status [folder]   Ledger, key, records, last session, and what changed since the last seal.
  record            Record one agent step: --actor, --action, --in <file>..., --out <file>...
  trace  <file>     Trace a file's bytes back to the files instruments sealed.
  review <ref>...   Sign off agent steps: --reviewer <name> --decision approved|question|rejected
  mcp               Serve the agent tools over MCP on standard input and output.
  help [command]    This help, or one command's.  --version prints the version.

The folder defaults to the current folder. Quote a path with spaces: "D:\\Instrument Data".

Options of watch and seal (and, where they apply, the other commands):
  --ledger <path>    the ledger file (default: <folder>/ImmutableQC/ledger.jsonl)
  --key <path>       the signing key (default: ~/.immutableqc/keys/<key id>.jwk)
  --station <name>   the station in new records (default: the ledger's, or this computer's name)
  --interval <s>     seconds between scans (default 2)
  --settle <s>       seconds a file must stay unchanged before it is sealed (default 10)
  --ignore <glob>    skip matching files and folders; repeatable; * and ? (always skipped:
                     .DS_Store, Thumbs.db, desktop.ini, ~$*, *.tmp)
  --pin-file <file>  after each batch, append the new head to this file (keep it on another
                     drive or a share)
  --quiet            print only problems
  --no-color         no colors (NO_COLOR is honored too)

Examples:
  node iqc.mjs watch "D:\\Results"            Windows
  node iqc.mjs seal ~/instrument-data         macOS, Linux
  node iqc.mjs audit . --report audit.html
  node iqc.mjs record --actor analyst-bot --action "Averaged the runs" --in raw.csv --out sum.csv
  node iqc.mjs trace summary.csv

Files: <folder>/ImmutableQC/ holds ledger.jsonl, README.txt and, while an agent runs,
agent.lock. Keys are kept in ~/.immutableqc/keys/. To audit in a browser, drop the folder on
https://immutableqc.com/app/ (nothing is uploaded). Needs Node.js 22 or later.
`

const COMMAND_HELP = {
  watch: `iqc watch [folder] [options]

Seals every file in the folder now, then keeps sealing new, changed and removed files until you
press Ctrl+C (or the process is stopped). It writes a watch-started record first and a
watch-stopped record when it stops. A file is sealed once its size and modification time have
not changed for --settle seconds (default 10: the Windows network-share client keeps file
details for up to 10 seconds); the folder is scanned every --interval seconds, so it works on
network shares too. Only one agent may write to a ledger at a time.

  --pin-file <file>  after each batch of records, append the head (one line) to this file

Options: --ledger --key --station --interval <s> (2) --settle <s> (10) --ignore <glob>
         --pin-file <file> --quiet --no-color
Example: node iqc.mjs watch "D:\\Results" --pin-file "H:\\pins\\results.pins"`,
  seal: `iqc seal [folder] [options]

Seals the folder once and exits: a scan record, then every file that is new, changed or removed
since the last seal. For a scheduled task or a pipeline. Exit 0 when done, 1 when it refused
(a broken ledger, a missing key, another agent running) or could not write, 2 for a usage or
read error.

Options: --ledger --key --station --settle <s> (10) --ignore <glob> --pin-file <file> --quiet
         --no-color
Example: node iqc.mjs seal /data/plate-reader --quiet`,
  audit: `iqc audit [folder] [options]

Finds every ledger in the folder: its own ImmutableQC/ledger.jsonl, the ImmutableQC/ledger.jsonl
of each folder under it (up to 6 deep), and every reviewer's *.ledger.jsonl. Checks each one
(every signature and link), reads every file to compare it with its seal, and traces each agent
step's inputs back to the files instruments sealed. Prints the verdict; exit 0 pass, 3 review
(recorded changes or steps to look at), 1 fail, 2 usage or read error. Writes nothing unless asked.

  --report <file.html>    the audit report: one self-contained HTML file
  --json <file.json>      the machine-readable report (- writes it to the standard output)
  --expect-head <ledger id>:<n>:<h>
                          fail unless record n's link is h in that ledger (a head pinned
                          earlier with iqc head, which prints this form). Without the ledger id
                          it binds to the folder's own ledger. Repeatable.
  --expect-key <keyId>    the signing keys allowed (repeatable): a ledger signed with a key that is
                          not listed fails, and the message lists the keys found.
  --station-key <keyId>   the key of an instrument station (repeatable). With it, a file counts
                          as measured only when a ledger signed by a listed key sealed it; a
                          listed key that signs no audited ledger fails. Without it, any ledger
                          that holds no agent steps measures, but then a lab audit with agent
                          steps cannot pass: it is the review item station-keys-not-listed,
                          naming the keys counted. To pass, list the instrument keys with
                          --station-key.
  --reviewer-key <keyId>  the key of a reviewer (repeatable). With it, only listed keys approve;
                          a rejection or question counts from any key.
  --allow-changes <glob>  recorded changes to files that match are expected (not for review);
                          repeatable
  --pin-file <file>       the heads written by watch or seal --pin-file: fail when a ledger no
                          longer holds one, or when a pinned ledger is not among those audited
  --ledger <file>         a ledger kept elsewhere (repeatable). One that seals files or holds
                          agent steps is audited against the folder, whatever its name; when the
                          folder has its own ledger, it has no folder, and the audit says so
  --strict                count items for review and notes as failures (a note that no head was
                          pinned fails too)
  --ignore --quiet --no-color

Without --expect-head or --pin-file, records removed from the end of a ledger cannot show; the
audit says so in a note.

Example: node iqc.mjs audit "D:\\Lab" --report audit.html --pin-file "H:\\pins\\results.pins"`,
  head: `iqc head [folder] [options]

Prints the current head (record number and link, n:h) on its own line, to pin somewhere else:
an email, an ELN entry, a printout. A later audit with --expect-head shows whether the ledger was
rewritten or cut short since. Exit 1 if the ledger does not verify.

Prints, on standard error, the audit command that checks it: --expect-head <ledger id>:<n>:<h>
and --expect-key. Options: --ledger --quiet --no-color
Example: node iqc.mjs head "D:\\Results"`,
  status: `iqc status [folder] [options]

Shows the ledger (records, intact or not), the station, whether the signing key is on this
computer, the head, whether an agent is running, the last session, and what changed since the
last seal (read-only: nothing is written).

Options: --ledger --key --ignore --quiet --no-color
Example: node iqc.mjs status`,
  record: `iqc record --actor <name> --action <text> [--in <file>]... --out <file>... [options]

Records one step an agent (or a person, or a script) took: the files it read and wrote, each by
its SHA-256 fingerprint and size, who took it and what it did. The record is signed and appended
to the ledger of the root folder (<root>/ImmutableQC/ledger.jsonl). Every file must be inside the
root; a path that leaves it, a symbolic link or a file reached through a linked folder is refused.
Then each input is traced: measured (an instrument sealed these bytes), derived (a recorded step
wrote them) or untraced. Exit 0 recorded, 1 refused or could not write, 2 usage or read error.

  --root <folder>    the folder the step works in (default: the current folder)
  --actor <name>     who took the step (1 to 64 characters)
  --action <text>    what it did, on one line (1 to 500 characters)
  --tool <name>      the program or model (default "-")
  --in <file>        a file it read; repeatable
  --in-ref <ref>     an input that is not a file under the root: <sha256>:<bytes>:<label>
  --out <file>       a file it wrote; repeatable, at least one
  --search <folder>  where to look for ledgers to trace the inputs (default: the root); repeatable
  --station-key <keyId>  count a file as measured only when a ledger signed by this key sealed it
                     (repeatable; see iqc help audit)
  --json <file>      the record and the traces as JSON (- for the output)
  --ledger --key --station --pin-file --quiet --no-color

Name every file the step read: a step with no --in traces to nothing measured, and an audit
lists it for review. An output may not be in an ImmutableQC folder, a *.ledger.jsonl file or the
folder of another ledger, and the root's ledger may not belong to a station (one that holds file
records): use a root of the agent's own.

Example, run in D:\\Lab\\agent-workspace, where inputs\\run-07.csv is a copy of a file the station
D:\\Lab\\hplc-3 sealed (the same bytes trace as measured):
  node iqc.mjs record --root "D:\\Lab\\agent-workspace" --search "D:\\Lab" --actor analyst-bot \\
    --action "Averaged the six injections" --in inputs\\run-07.csv --out summary.csv`,
  trace: `iqc trace <file> [options]

Traces the file's bytes back through the recorded agent steps to the files instruments sealed,
and prints the tree. Exit 0 when the file was measured, or every branch ends in a measured file;
3 when something on the way is untraced (or the steps form a cycle); 2 for a usage or read error.

  --search <folder>  where to look for ledgers (default: the current folder); repeatable
  --station-key <keyId>   count a file as measured only when a ledger signed by this key sealed it
  --reviewer-key <keyId>  count an approval only from this key (both repeatable; see iqc help audit)
  --json <file>      the trace as JSON (- for the output)

Example: node iqc.mjs trace summary.csv --search "D:\\Lab"`,
  review: `iqc review <ledger id>:<n>[:<link>]... --reviewer <name> --decision <decision> [options]

Signs off records (usually agent steps): approved, question or rejected, with an optional note.
The review goes in the reviewer's own ledger (default ./<reviewer>.ledger.jsonl), which an audit
of the lab folder finds and reads. Each record is looked up under --search and its link checked;
a reference whose link does not match is refused. The signing key identifies whoever holds it on
this computer, not a person. Exit 0 recorded, 1 refused, 2 usage or read error.

  --reviewer <name>  who reviews (1 to 64 characters)
  --decision <d>     approved, question or rejected
  --note <text>      why (1 to 500 characters)
  --search <folder>  where to look for the ledgers reviewed (default: the current folder)
  --ledger <file>    the reviewer's ledger
  --json <file>      the review as JSON (- for the output)
  --key --station --pin-file --quiet --no-color

Example: node iqc.mjs review 3f2a…:4 --reviewer "J. Rivera" --decision approved --search "D:\\Lab"`,
  mcp: `iqc mcp [options]

A Model Context Protocol server on standard input and output, for an AI agent that works on lab
files: the agent calls check_inputs before it uses files, record_step after it writes files, and
trace or audit_summary before it reports. Standard output carries protocol messages only;
everything else goes to standard error. Paths are relative to the root and confined to it. It
never uses the network.
Protocol versions: ${SUPPORTED_VERSIONS.join(', ')}.

Starting it writes <root>/ImmutableQC/ (ledger.jsonl with an mcp-started record, README.txt and,
while it runs, agent.lock) and, for a new ledger, a new signing key in ~/.immutableqc/keys/. It
holds the root's ledger for as long as it runs, so a root takes one writer at a time: one server
or one iqc record. It stops when standard input closes, with an mcp-stopped record.

  --root <folder>    the folder the agent works in (default: the current folder)
  --search <folder>  where to look for the instruments' ledgers (default: the root); repeatable.
                     Give the lab folder: a file sealed by a station outside every --search
                     folder reads as untraced
  --actor <name>     the actor of each step unless the agent names one (default "agent")
  --tool <name>      the tool of each step unless the agent names one (default "-")
  --station-key <keyId>   count a file as measured only when a ledger signed by this key sealed it
  --reviewer-key <keyId>  count an approval only from this key (both repeatable; see iqc help audit)
  --ledger --key --station --pin-file --ignore --quiet

Client setup (JSON; the file and its place depend on the client):
  {"command": "node",
   "args": ["/path/to/iqc.mjs", "mcp", "--root", "/lab/agent-workspace", "--search", "/lab"]}`,
  help: 'iqc help [command]\n\nShows the help, or one command\'s.',
}

async function run(argv, { stdout = process.stdout, stderr = process.stderr, env = process.env, signals = process, stdin = process.stdin } = {}) {
  const major = Number(String(process.versions.node).split('.')[0])
  if (!(major >= 22)) {
    stderr.write(`iqc needs Node.js 22 or later; this is Node.js ${process.versions.node}. Get a current version from https://nodejs.org\n`)
    return EXIT_USAGE
  }
  let out = new Out({ stdout, stderr, env })
  let command = null
  try {
    const a = parseArgs(argv)
    command = a.command
    if (a.version) { stdout.write(`iqc ${AGENT_VERSION}\n`); return EXIT_OK }
    if (a.help || command === null) {
      const topic = a.topic || (command !== 'help' ? command : null)
      stdout.write((topic && COMMAND_HELP[topic] ? COMMAND_HELP[topic] + '\n' : HELP))
      return EXIT_OK
    }
    // with --json -, the JSON is the standard output; the human lines go to standard error
    // (and iqc mcp: the standard output is the protocol)
    const humanOut = command === 'mcp' || a.opts.json === '-' ? stderr : stdout
    out = new Out({ quiet: !!a.opts.quiet, noColor: !!a.opts['no-color'], env, stdout: humanOut, stderr })
    const ctx = { folder: a.folder, file: a.file, subjects: a.subjects, opts: a.opts, out, stdout, signals, stdin }
    if (command === 'watch' || command === 'seal') return await runSession(command, ctx)
    if (command === 'audit') return await runAudit(ctx)
    if (command === 'head') return await runHead(ctx)
    if (command === 'status') return await runStatus(ctx)
    if (command === 'record') return await runRecord(ctx)
    if (command === 'trace') return await runTrace(ctx)
    if (command === 'review') return await runReview(ctx)
    if (command === 'mcp') return await runMcp(ctx)
    return EXIT_USAGE
  } catch (e) {
    if (e instanceof UserError) {
      out.error(e.message)
      return e.exitCode
    }
    out.error(`Something went wrong that iqc did not expect: ${e && e.message ? e.message : e}`)
    if (env.IQC_DEBUG === '1') stderr.write(`${e && e.stack ? e.stack : e}\n`)
    else out.error('Run it again with IQC_DEBUG=1 to see the details.')
    return command === 'audit' || command === 'trace' ? EXIT_USAGE : EXIT_FAIL
  }
}

return { HELP, COMMAND_HELP, run }
})()

process.exitCode = await __iqc_cli.run(process.argv.slice(2))
