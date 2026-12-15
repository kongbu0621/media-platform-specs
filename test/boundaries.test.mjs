import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actions, createRegistry, digest, evaluate } from '../dist/index.js'
import { input, time, cover } from './fixtures.mjs'

const duration = (basis = 'PRIMARY_VIDEO') => ({ ...time(5, 2), durationBasis: basis, inclusive: true })
const broken = [
  [
    'implicit query without an action list',
    (v) => {
      delete v.cap.requested
      v.cap.requireQuery = true
    },
  ],
  ['unknown declaration rule', (v) => (v.p.declarationRequired = 0)],
  ['null title rule', (v) => (v.p.title = null)],
  ['unknown nested constraint', (v) => (v.p.title.min = 8)],
  ['extra selector dimension', (v) => (v.p.selector.channel = 'special')],
  ['array as scope', (v) => (v.cap.adapter.scope = [])],
  ['string completeness', (v) => (v.facts.video.report.inventoryComplete = 'false')],
  ['unknown picture attachment', (v) => delete v.facts.video.report.streamInventory[0].attached],
  ['invalid format', (v) => (v.facts.video.report.format = 123)],
  ['false cover', (v) => (v.facts.cover = false)],
  [
    'container evidence as stream duration',
    (v) => {
      v.p.duration = duration()
      v.facts.video.report.streamInventory[0].streamDuration.source = 'format.duration'
    },
  ],
  ['unsupported required precision', (v) => (v.p.duration = { ...duration(), precision: 'ns' })],
  ['non-text tag', (v) => (v.fields.tags = [null])],
  ['ambiguous subject', (v) => (v.cap.stableAccountId = v.cap.account.scope.stableAccountId = ' person ')],
  ['null inventory entry', (v) => (v.facts.video.report.streamInventory = [null])],
  ['null coverage entry', (v) => (v.facts.video.report.checkedStreams = [null])],
  ['missing selector', (v) => delete v.p.selector],
  ['action map instead of list', (v) => (v.cap.requested = { UPLOAD: true })],
]
for (const [name, edit] of broken)
  test('unresolved: ' + name, () => {
    const v = input()
    edit(v)
    const result = v.run()
    assert.equal(result.state, 'UNRESOLVED')
    assert.ok(result.issues.some((i) => i.state === 'UNRESOLVED'))
  })
test('malformed rules cannot silently vanish during resolution or direct evaluation', () => {
  for (const change of [
    (p) => (p.title.minLength = 3),
    (p) => (p.title = false),
    (p) => (p.duration = null),
    (p) => (p.cover = {}),
    (p) => (p.dimensions = []),
    (p) => (p.title.required = 1),
    (p) => (p.duration = { ...duration(), denominator: '0' }),
    (p) => (p.rules.scope = []),
    (p) => (p.rules.scope.unknown = 'new'),
    (p) => (p.title.unit = 'graphemes'),
    (p) => (p.selector.flavor = 'mobile'),
    (p) => (p.rules.scope = { ...p.selector, entry: 'wrong' }),
    (p) => (p.rules.revoked = true),
  ]) {
    const { p, facts, run } = input()
    facts.cover = cover()
    change(p)
    assert.equal(createRegistry([p]).resolve(p.selector, 50).ok, false, String(change))
    assert.equal(run().state, 'UNRESOLVED', String(change))
  }
  const { p } = input()
  assert.equal(createRegistry([p]).resolve({ ...p.selector, channel: 'web' }, 50).ok, false)
  assert.equal(createRegistry([{ ...p, selector: null }]).resolve(p.selector, 50).ok, false)
})
test('JSON shape errors remain explicit and never reassign another action', () => {
  for (const edit of [
    (v) => (v.cap.requireQuery = 0),
    (v) => (v.cap.requested = [null]),
    (v) => (v.cap.requested = []),
    (v) => (v.cap.requested = ['PUBLISH']),
    (v) => (v.cap.requested = ['UPLOAD', 'UPLOAD']),
    (v) => (v.fields.tags = 'travel'),
    (v) => (v.fields.declaration = 1),
    (v) => (v.fields.description = false),
    (v) => (v.facts.video.report.format = '   '),
    (v) => (v.facts.video.report.format = 'gif'),
    (v) => (v.cap.adapter = { ...v.cap.adapter, restriction: true }),
    (v) => (v.p.duration = { ...duration('CONTAINER'), unit: 'us' }),
    (v) => {
      v.p.duration = duration('CONTAINER')
      v.facts.video.report.containerDuration = { ...time(2), source: 'duration_ts' }
    },
    (v) => (v.facts.cover = coverWithUnknownAttachment()),
    (v) => (v.facts.video.report.streamInventory[0].attached = 0),
    (v) => (v.facts.video.report.checkedStreams[0].exitCode = '0'),
  ]) {
    const v = input()
    edit(v)
    assert.equal(v.run().state, 'UNRESOLVED', String(edit))
  }
  function coverWithUnknownAttachment() {
    const c = cover()
    c.report.streamInventory[0].attached = null
    return c
  }
  const v = input()
  for (const key of ['p', 'facts', 'fields', 'cap']) {
    const bad = { ...v, [key]: null }
    assert.equal(evaluate(bad.p, bad.facts, bad.fields, bad.cap, 50).state, 'UNRESOLVED')
  }
})
test('exact positions, selected stream identity and display values survive JSON replay', () => {
  const { p, facts, run } = input(),
    r = facts.video.report
  const row = r.streamInventory[0]
  row.index = r.checkedStreams[0].index = facts.video.primary = 7
  r.streamInventory.unshift({ index: 2, kind: 'audio', attached: false })
  r.checkedStreams.push({ ...r.checkedStreams[0], index: 2 })
  p.dimensions = { basis: 'DISPLAY', maxWidth: 240, maxHeight: 320 }
  p.duration = duration()
  const d = run()
  assert.equal(d.state, 'ALLOW')
  const rows = d.measurements.filter((m) => m.streamIndex === 7)
  assert.deepEqual(
    rows.map((m) => m.path),
    ['displayWidth', 'displayHeight', 'streamDuration'].map((k) => 'video.report.streamInventory[1].' + k)
  )
  assert.deepEqual(
    rows.map((m) => m.actual),
    [240, 320, time(2)]
  )
  p.duration = duration('CONTAINER')
  const block = run().issues.find((i) => i.code === 'LIMIT')
  assert.equal(block.path, 'video.report.containerDuration')
  assert.equal(block.basis, 'CONTAINER')
  assert.ok(!('streamIndex' in block))
})
test('input changes cannot rewrite old measurements, findings or digests', () => {
  const { p, facts, run } = input()
  p.duration = { ...duration(), ...time(1) }
  const d = run(),
    copy = structuredClone(d)
  assert.equal(d.state, 'BLOCK')
  const finding = d.issues.find((i) => i.code === 'LIMIT')
  assert.equal(finding.streamIndex, 0)
  assert.equal(finding.basis, 'PRIMARY_VIDEO')
  p.duration.numerator = '5'
  facts.video.report.streamInventory[0].streamDuration.numerator = '3'
  assert.deepEqual(d, copy)
  assert.equal(run().state, 'ALLOW')
  assert.notEqual(run().profileDigest, d.profileDigest)
  assert.notEqual(run().inputDigest, d.inputDigest)
  const a = run()
  a.measurements.find((m) => m.basis === 'PRIMARY_VIDEO').actual.numerator = '100'
  assert.equal(facts.video.report.streamInventory[0].streamDuration.numerator, '3')
})
test('expired limits never shadow a current prohibition, and read-only checks stay independent', () => {
  const { cap, run, fields } = input()
  cap.requested = ['QUERY', 'UPLOAD']
  fields.title = '标题超出限制'
  cap.adapter.supports.UPLOAD = 'UNKNOWN'
  cap.account.supports.UPLOAD = 'UNSUPPORTED'
  const d = run()
  assert.deepEqual(d.actions, { UPLOAD: 'BLOCK', QUERY: 'ALLOW' })
  assert.equal(d.state, 'BLOCK')
  assert.equal(d.evidence.account.supports.UPLOAD, 'UNSUPPORTED')
  cap.account.expiresAt = 50
  const stale = run()
  assert.equal(stale.evidence.account.reason, 'EXPIRED')
  assert.equal(stale.evidence.account.supports.UPLOAD, 'UNKNOWN')
  assert.equal(stale.actions.QUERY, 'UNRESOLVED')
  assert.equal(stale.actions.UPLOAD, 'BLOCK')
  fields.title = '短'
  assert.equal(run().state, 'UNRESOLVED')
})
test('evidence summaries include only requested decisions and bind exact revisions without raw data', () => {
  const { p, cap, run } = input()
  cap.account.source = 'sample-source'
  cap.adapter.revision = 'sample-revision'
  const d = run()
  assert.ok(!JSON.stringify(d).includes('sample-source'))
  assert.ok(!JSON.stringify(d).includes('sample-revision'))
  for (const [role, e] of Object.entries({ rules: p.rules, account: cap.account, adapter: cap.adapter })) {
    const ref = d.evidence[role]
    assert.equal(ref.digest, digest(e))
    assert.equal(ref.reason, null)
    assert.deepEqual(ref.supports, { UPLOAD: 'SUPPORTED' })
  }
  assert.deepEqual(d.evidence, run(51).evidence)
})
test('a scheduled decision never outlives the submission instant', () => {
  const { p, cap, fields, run } = input()
  for (const e of [p.rules, cap.account, cap.adapter]) e.supports.SCHEDULE = 'SUPPORTED'
  fields.scheduleAt = 70
  assert.equal(run(69).window.expiresAt, 70)
  assert.equal(run(70).state, 'BLOCK')
  assert.equal(run(70).window, null)
  cap.requested = ['QUERY']
  assert.equal(run(70).state, 'ALLOW')
  assert.equal(run(70).window.expiresAt, cap.account.expiresAt)
})
test('the public action vocabulary is immutable at runtime', () => {
  assert.ok(Object.isFrozen(actions))
})

test('unused cover constraints and write fields do not contaminate unrelated actions', () => {
  const { p, cap, facts, fields, run } = input()
  p.cover = {}
  assert.equal(createRegistry([p]).resolve(p.selector, 50).ok, false)
  assert.equal(run().state, 'ALLOW')
  facts.cover = cover()
  assert.equal(run().state, 'UNRESOLVED')
  cap.requested = ['QUERY']
  fields.title = null
  delete facts.video
  assert.equal(run().state, 'ALLOW')
  assert.deepEqual(run().measurements, [])
})
test('incomplete, cancelled and mismatched reports never establish coverage', () => {
  for (const change of [
    (r) => (r.status = 'CANCELLED'),
    (r) => (r.status = 'INCOMPLETE'),
    (r) => (r.checkedStreams[0].status = 'INVALID'),
    (r) => (r.checkedStreams[0].reason = 'ABORTED'),
    (r) => (r.checkedStreams[0].mode = 'SAMPLE'),
    (r) => (r.checkedStreams[0].index = 3),
    (r) => (r.checkedStreams[0].index = '0'),
    (r) => (r.streamInventory[0].kind = 'audio'),
    (r) => (r.streamInventory[0].kind = 'data'),
    (r) => (r.byteLength = 0),
    (r) => (r.configDigest = 'invalid'),
    (r) => (r.toolchainDigest = null),
    (r) => (r.streamInventory[0].index = -1),
    (r) => {
      r.streamInventory.push({ index: 1, kind: 'audio', attached: false })
      r.checkedStreams.push({ ...r.checkedStreams[0] })
    },
    (r) => {
      r.streamInventory.push({ ...r.streamInventory[0], index: 1 })
      r.checkedStreams.push({ ...r.checkedStreams[0], index: 1 })
    },
    (r) => {
      r.streamInventory.push({ ...r.streamInventory[0] })
      r.checkedStreams.push({ ...r.checkedStreams[0], index: 1 })
    },
  ]) {
    const { facts, run } = input()
    change(facts.video.report)
    assert.equal(run().state, 'UNRESOLVED', String(change))
  }
  const { facts, run } = input()
  facts.video.report.status = 'INVALID'
  assert.equal(run().state, 'BLOCK')
  facts.video.sha256 = 'c'.repeat(64)
  assert.equal(run().state, 'UNRESOLVED')
})
test('invalid JSON values and lossy numbers stop before a decision is produced', () => {
  const { fields, run } = input()
  for (const bad of [undefined, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, 1n, new Date(), '\uD800']) {
    fields.title = bad
    assert.throws(() => run(), TypeError)
  }
})
test('inactive rule limits cannot block, active independent prohibitions still can', () => {
  const { cap, fields, p, run } = input()
  fields.title = '这是一条很长的标题'
  p.rules.expiresAt = 50
  assert.equal(run().state, 'UNRESOLVED')
  assert.equal(run().window, null)
  cap.account.supports.UPLOAD = 'UNSUPPORTED'
  assert.equal(run().state, 'BLOCK')
  cap.account.supports.UPLOAD = 'SUPPORTED'
  cap.adapter.expiresAt = 50
  p.rules.expiresAt = 51
  assert.equal(run().state, 'BLOCK')
})

test('invalid clocks never coerce, survive in output or establish a window', () => {
  const { cap, fields, p, run } = input()
  fields.scheduleAt = 70
  for (const e of [p.rules, cap.account, cap.adapter]) e.supports.SCHEDULE = 'SUPPORTED'
  for (const bad of [null, -1, true, [], { toString: 1 }, '90', Number.MAX_SAFE_INTEGER + 1]) {
    const d = run(bad)
    assert.equal(d.asOf, null)
    assert.equal(d.state, 'UNRESOLVED')
    assert.equal(d.window, null)
    assert.deepEqual(JSON.parse(JSON.stringify(d)), d)
  }
  assert.equal(run(0).asOf, 0)
  assert.equal(createRegistry({}).resolve(p.selector, 50).ok, false)
})
test('zero-byte damage, a missing byte count and a contradictory report remain distinct', () => {
  const { facts, run } = input(),
    v = facts.video
  v.byteLength = v.report.byteLength = 0
  assert.equal(run().state, 'UNRESOLVED')
  v.report.status = 'INVALID'
  assert.equal(run().state, 'BLOCK')
  delete v.byteLength
  assert.equal(run().state, 'UNRESOLVED')
})
test('malformed fields and missing dimensions cannot silently pass', () => {
  for (const edit of [
    (v) => (v.fields.unknown = 'unknown'),
    (v) => (v.fields.title = 0),
    (v) => (v.facts.audio = {}),
    (v) => (v.cap.adapter = null),
    (v) => delete v.cap.account,
    (v) => {
      v.p.dimensions = { basis: 'ENCODED', maxWidth: 320, maxHeight: 240 }
      v.facts.video.report.streamInventory[0].width = null
    },
  ]) {
    const v = input()
    edit(v)
    assert.equal(v.run().state, 'UNRESOLVED', String(edit))
  }
  const { cap, run } = input()
  cap.requested = ['VISIBILITY']
  assert.equal(run().state, 'BLOCK')
})
