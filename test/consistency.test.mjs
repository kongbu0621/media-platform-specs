import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRegistry, digest, evaluate } from '../dist/index.js'
import { input, cover, time } from './fixtures.mjs'

test('two individually valid reports cannot classify one input as both video and cover', () => {
  const { facts, cap, run } = input()
  facts.cover = cover()
  const good = run()
  assert.equal(good.state, 'ALLOW')
  const picture = facts.cover
  picture.sha256 = picture.report.inputSha256 = facts.video.sha256
  for (const bytes of [42, 43]) {
    picture.byteLength = picture.report.byteLength = bytes
    const d = run()
    assert.equal(d.state, 'UNRESOLVED')
    assert.ok(d.issues.some((i) => i.code === 'CONFLICTING_ASSETS'))
  }
  cap.requested = ['QUERY']
  assert.equal(run().state, 'ALLOW')
})

test('each demuxer has its own alias group', () => {
  const { facts, run } = input()
  const r = facts.video.report
  for (const format of ['mov', 'mov,mp4,m4a,3gp,3g2,mj2', 'mp4', 'matroska,webm', 'webm', 'avi', 'mpegts']) {
    r.format = format
    assert.equal(run().state, 'ALLOW', format)
  }
  for (const format of ['mov,webm', 'mp4,mp4', 'avi,mpegts', 'mp4,', 'mov,png_pipe']) {
    r.format = format
    assert.equal(run().state, 'UNRESOLVED', format)
  }
})

test('full coverage must agree with the inspector metadata when present', () => {
  for (const slot of ['video', 'cover']) {
    const { facts, run } = input()
    facts.cover = cover()
    const report = facts[slot].report
    const valid = { inspector: '0.1.0-alpha.1', reason: 'REQUEST_COVERED', sampleMs: null }
    Object.assign(report, valid)
    assert.equal(run().state, 'ALLOW')
    for (const bad of [
      { inspector: '' },
      { inspector: null },
      { reason: 'ABORTED' },
      { reason: 'INPUT_CHANGED' },
      { reason: 'DECODE_ERROR' },
      { sampleMs: 1000 },
      { sampleMs: 0 },
    ]) {
      Object.assign(report, valid, bad)
      assert.equal(run().state, 'UNRESOLVED', JSON.stringify({ slot, bad }))
    }
  }
})

test('container limits survive a missing primary without inventing stream facts', () => {
  const { facts, p, run } = input()
  p.duration = { ...time(2), durationBasis: 'CONTAINER', inclusive: true }
  p.dimensions = { basis: 'DISPLAY', maxWidth: 1, maxHeight: 1 }
  facts.video.primary = 9
  const d = run()
  assert.equal(d.state, 'BLOCK')
  assert.ok(d.issues.some((i) => i.code === 'MISSING_PRIMARY'))
  assert.deepEqual(
    d.issues.filter((i) => i.code === 'LIMIT').map((i) => i.path),
    ['video.report.containerDuration']
  )
  assert.ok(!d.measurements.some((m) => 'streamIndex' in m))
  p.duration.durationBasis = 'PRIMARY_VIDEO'
  assert.equal(run().state, 'UNRESOLVED')
  p.duration.durationBasis = 'CONTAINER'
  facts.video.report.inputSha256 = 'e'.repeat(64)
  assert.equal(run().state, 'UNRESOLVED')
})

function fullPlan() {
  const v = input()
  v.cap.requested = ['UPLOAD', 'SUBMIT', 'QUERY']
  for (const e of [v.p.rules, v.cap.adapter, v.cap.account]) e.supports.SCHEDULE = 'SUPPORTED'
  v.fields.scheduleAt = 80
  v.fields.visibility = 'PRIVATE'
  v.facts.cover = cover()
  return v
}
const passing = {
  UPLOAD: 'ALLOW',
  SUBMIT: 'ALLOW',
  QUERY: 'ALLOW',
  COVER: 'ALLOW',
  VISIBILITY: 'ALLOW',
  SCHEDULE: 'ALLOW',
}

test('field and capability failures have the same action scope', () => {
  for (const [action, edit, expected] of [
    ['COVER', (v) => (v.p.cover.maxWidth = 319), 'BLOCK'],
    ['COVER', (v) => (v.p.cover = null), 'UNRESOLVED'],
    ['COVER', (v) => (v.facts.cover.report.status = 'CANCELLED'), 'UNRESOLVED'],
    ['COVER', (v) => (v.facts.cover.report.status = 'INVALID'), 'BLOCK'],
    ['SCHEDULE', (v) => (v.fields.scheduleAt = 50), 'BLOCK'],
    ['VISIBILITY', (v) => (v.fields.visibility = ''), 'BLOCK'],
  ]) {
    const v = fullPlan()
    edit(v)
    const d = v.run()
    assert.equal(d.state, expected)
    assert.deepEqual(d.actions, { ...passing, [action]: expected }, String(edit))
    assert.ok(d.issues.every((i) => i.scope === action))
    const control = fullPlan()
    control.cap.account.supports[action] = expected === 'BLOCK' ? 'UNSUPPORTED' : 'UNKNOWN'
    assert.deepEqual(d.actions, control.run().actions)
  }
})

test('local failure, unknown capability and independent denial do not overwrite one another', () => {
  const v = fullPlan()
  v.p.cover.maxWidth = 100
  delete v.cap.adapter.supports.SCHEDULE
  v.cap.account.supports.SUBMIT = 'UNSUPPORTED'
  v.cap.requested.reverse()
  const d = v.run()
  assert.equal(d.state, 'BLOCK')
  assert.deepEqual(d.actions, { ...passing, COVER: 'BLOCK', SCHEDULE: 'UNRESOLVED', SUBMIT: 'BLOCK' })
  assert.deepEqual(d.issues.map((i) => i.scope).sort(), ['COVER', 'SCHEDULE', 'SUBMIT'])
  v.facts.video.report.status = 'INVALID'
  assert.deepEqual(v.run().actions, {
    UPLOAD: 'BLOCK',
    SUBMIT: 'BLOCK',
    COVER: 'BLOCK',
    SCHEDULE: 'BLOCK',
    VISIBILITY: 'BLOCK',
    QUERY: 'ALLOW',
  })
})

test('a decision cannot depend on properties absent from its JSON snapshot', () => {
  const { fields, run } = input()
  Object.defineProperty(fields, 'title', { value: '短', enumerable: false })
  assert.throws(run, TypeError)
  let reads = 0
  Object.defineProperty(fields, 'title', {
    get() {
      reads++
      return '短'
    },
    enumerable: true,
  })
  assert.throws(run, TypeError)
  assert.equal(reads, 0)
  const tags = ['a']
  tags.extra = true
  assert.throws(() => digest(tags), TypeError)
  assert.throws(() => digest({ [Symbol('a')]: 1 }), TypeError)
  assert.throws(() => digest(Array(2)), TypeError)
  const cycle = {}
  cycle.next = cycle
  assert.throws(() => digest(cycle), TypeError)
})

test('the registry validates the same JSON boundary before taking snapshots', () => {
  for (const bad of ['\ud800', new Date(), Number.MAX_SAFE_INTEGER + 1]) {
    const { p, run } = input()
    p.rules.source = bad
    assert.throws(run, TypeError)
    assert.throws(() => createRegistry([p]), TypeError)
  }
  const { p } = input()
  Object.defineProperty(p, 'title', { enumerable: false })
  assert.throws(() => createRegistry([p]), TypeError)
})

test('shared plain data, reordering and JSON round trips preserve canonical decisions', () => {
  const { p, cap, fields, facts, run } = fullPlan()
  cap.adapter.scope = p.selector
  const d = run()
  const args = JSON.parse(JSON.stringify([p, facts, fields, cap]))
  assert.deepEqual(evaluate(...args, 50), d)
  const selected = createRegistry([p]).resolve(p.selector, 50)
  assert.equal(selected.ok, true)
  assert.deepEqual(evaluate(selected.profile, facts, fields, cap, 50), d)
  assert.equal(digest({ a: 1, b: [p, p] }), digest({ b: [structuredClone(p), structuredClone(p)], a: 1 }))
})

test('disputed assets cannot establish a size limit, independent vetoes remain in effect', () => {
  const { p, facts, cap, run } = input()
  p.cover.maxWidth = 1
  facts.cover = cover()
  facts.cover.report.inputSha256 = facts.cover.sha256 = facts.video.sha256
  assert.equal(run().state, 'UNRESOLVED')
  assert.ok(!run().issues.some((i) => i.code === 'LIMIT'))
  cap.adapter.supports.UPLOAD = 'UNSUPPORTED'
  assert.equal(run().state, 'BLOCK')
})
test('a supplied tool record for full inspection must identify both tools', () => {
  const { facts, run } = input()
  const r = facts.video.report
  r.tools = { ffprobe: '7.1', ffmpeg: '7.1' }
  assert.equal(run().state, 'ALLOW')
  for (const tools of [null, {}, { ffprobe: '7.1', ffmpeg: null }, { ffmpeg: '7.1', ffprobe: '' }]) {
    r.tools = tools
    const d = run()
    assert.equal(d.state, 'UNRESOLVED')
    assert.ok(d.issues.some((i) => i.path === 'video.report.tools'))
  }
})
test('registry lookups cannot match a selector that drops a dimension on serialization', () => {
  const { p } = input()
  const selector = { ...p.selector }
  Object.defineProperty(selector, 'region', { enumerable: false })
  assert.throws(() => createRegistry([p]).resolve(selector, 50), TypeError)
})

test('a missing selector never picks the only profile by default', () => {
  const { p } = input()
  const registry = createRegistry([p])
  for (const invalid of [null, undefined, [], 0, 'alpha']) {
    assert.deepEqual(registry.resolve(invalid, 50), { ok: false, reason: 'NO_MATCH' })
  }
})
