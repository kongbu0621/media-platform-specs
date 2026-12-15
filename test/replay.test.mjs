import test from 'node:test'
import assert from 'node:assert/strict'
import { createRegistry, digest, evaluate } from '../dist/index.js'
import { input, cover, time } from './fixtures.mjs'

const decoded = (start = '0', end = '50', timeBase = '1/25') => ({ start, end, timeBase })

// The video is second in the inventory and first in the decode results.
// Packet counts and time bases on an audio track need not match the decoder's.
function mixed() {
  const v = input()
  v.cap.requireQuery = true
  const video = v.facts.video
  const { streamInventory: streams, checkedStreams: checks } = video.report
  video.primary = 7
  Object.assign(streams[0], { index: 7, declaredFrames: '50', timeBase: '1/12800' })
  Object.assign(checks[0], { index: 7, range: decoded() })
  streams.unshift({
    index: 2,
    kind: 'audio',
    attached: false,
    declaredFrames: '131',
    timeBase: '1/44100',
    width: null,
    height: null,
    displayWidth: null,
    displayHeight: null,
    streamDuration: time(3),
  })
  checks.push({ ...checks[0], index: 2, frames: 130, range: decoded('-10', '133110', '1/44100') })
  return { ...v, streams, checks }
}

function conflict(d, path, scope = 'WRITES') {
  assert.equal(d.state, 'UNRESOLVED')
  assert.deepEqual(
    d.issues.map((i) => [i.code, i.path, i.scope]),
    [['CONFLICTING_REPORT', path, scope]]
  )
}

test('FULL video count follows the stream index and only rejects a short decode', () => {
  const { streams, checks, run } = mixed()
  for (const count of [null, '0', '49', '50']) {
    streams[1].declaredFrames = count
    assert.equal(run().state, 'ALLOW')
  }
  for (const count of ['51', '9007199254740993', '', '-1', '50.0', 50, {}, false]) {
    streams[1].declaredFrames = count
    conflict(run(), 'video.report.streamInventory[1].declaredFrames')
  }
  checks.reverse()
  streams[1].declaredFrames = '51'
  conflict(run(), 'video.report.streamInventory[1].declaredFrames')
  checks[1].frames = 51
  assert.equal(run().state, 'ALLOW')
})

test('supplied FULL decode ranges require ordered integer ticks and a positive time base on every track', () => {
  const { checks, run } = mixed()
  for (const row of [0, 1]) {
    const original = checks[row].range
    for (const range of [
      null,
      {},
      [],
      decoded(0),
      decoded('1.5'),
      decoded('10', '9'),
      decoded('9007199254740993', '9007199254740992'),
      decoded('0', '50', '0/25'),
      decoded('0', '50', '1/0'),
      decoded('0', '50', 25),
      decoded('0', '50', '1/-25'),
    ]) {
      checks[row].range = range
      conflict(run(), 'video.report.checkedStreams[' + row + '].range')
    }
    checks[row].range = original
    assert.equal(run().state, 'ALLOW')
  }
})

test('decoded ticks cannot replace or override the chosen duration or its clock', () => {
  const { p, streams, checks, run } = mixed()
  p.duration = { ...time(2), durationBasis: 'PRIMARY_VIDEO', inclusive: true }
  checks[0].range = decoded('-1', '50', '1/25')
  assert.equal(run().state, 'ALLOW')
  streams[1].streamDuration = null
  assert.equal(run().state, 'UNRESOLVED')
  p.duration.durationBasis = 'CONTAINER'
  assert.equal(run().state, 'BLOCK')
})

test('a contradictory video invalidates its measurements, independent prohibitions still apply', () => {
  const { p, cap, checks, run } = mixed()
  p.dimensions = { basis: 'ENCODED', maxWidth: 1, maxHeight: 1 }
  p.duration = { ...time(1), durationBasis: 'CONTAINER', inclusive: true }
  cap.requested = ['UPLOAD', 'SUBMIT']
  assert.equal(run().state, 'BLOCK')
  checks[0].frames--
  const d = run()
  conflict(d, 'video.report.streamInventory[1].declaredFrames')
  assert.deepEqual(d.actions, { UPLOAD: 'UNRESOLVED', SUBMIT: 'UNRESOLVED', QUERY: 'ALLOW' })
  assert.deepEqual(
    d.measurements.map((m) => m.path),
    ['title']
  )
  cap.account.supports.SUBMIT = 'UNSUPPORTED'
  assert.equal(run().state, 'BLOCK')
  assert.deepEqual(run().actions, { UPLOAD: 'UNRESOLVED', SUBMIT: 'BLOCK', QUERY: 'ALLOW' })
  cap.requested = ['QUERY']
  assert.equal(run().state, 'ALLOW')
})

test('a disputed cover affects only COVER and survives JSON replay', () => {
  const { p, facts, fields, cap, run } = mixed()
  facts.cover = cover()
  const r = facts.cover.report
  r.streamInventory[0].declaredFrames = '2'
  const d = run()
  conflict(d, 'cover.report.streamInventory[0].declaredFrames', 'COVER')
  assert.deepEqual(d.actions, { COVER: 'UNRESOLVED', UPLOAD: 'ALLOW', QUERY: 'ALLOW' })
  const replay = JSON.parse(JSON.stringify([p, facts, fields, cap, 50]))
  assert.deepEqual(evaluate(...replay), d)
  r.streamInventory[0].declaredFrames = '1'
  r.checkedStreams[0].range = null
  conflict(run(), 'cover.report.checkedStreams[0].range', 'COVER')
  r.checkedStreams[0].range = decoded('0', '1')
  assert.equal(run().state, 'ALLOW')
})

test('omitted projection metadata is distinct from missing evidence on a cancelled inspection', () => {
  const { checks, streams, facts, run } = mixed()
  for (const s of streams) delete s.declaredFrames
  for (const c of checks) delete c.range
  assert.equal(run().state, 'ALLOW')
  checks[0].range = null
  facts.video.report.status = 'CANCELLED'
  assert.equal(run().issues[0].code, 'INSUFFICIENT_COVERAGE')
  facts.video.report.status = 'INVALID'
  assert.equal(run().issues[0].code, 'DAMAGED')
})

test('a live object view cannot be hashed as one value and evaluated as another', () => {
  const { p, facts, fields, cap } = input()
  const view = new Proxy(fields, {
    get(target, key) {
      return key === 'title' ? '新的标题啊' : target[key]
    },
  })
  assert.throws(() => evaluate(p, facts, view, cap, 50), TypeError)
  assert.throws(() => digest({ fields: view }), TypeError)
  assert.throws(() => createRegistry([new Proxy(p, {})]), TypeError)
  assert.throws(() => createRegistry([p]).resolve(new Proxy(p.selector, {}), 50), TypeError)
  cap.requested = new Proxy(['UPLOAD'], {})
  assert.throws(() => evaluate(p, facts, fields, cap, 50), TypeError)
})

test('an omitted rotation still requires physically consistent display axes', () => {
  const { p, facts, run } = input()
  const s = facts.video.report.streamInventory[0]
  s.pixelAspect = '1:1'
  p.dimensions = { basis: 'DISPLAY', maxWidth: 240, maxHeight: 240 }
  for (const [displayWidth, displayHeight] of [
    [240, 240],
    [239, 240],
    [240, 239],
    [1, 1],
  ]) {
    Object.assign(s, { displayWidth, displayHeight })
    const d = run()
    assert.equal(d.state, 'UNRESOLVED')
    assert.ok(d.issues.every((i) => i.code === 'CONFLICTING_REPORT'))
  }
  for (const [displayWidth, displayHeight] of [
    [320, 240],
    [240, 320],
  ]) {
    Object.assign(s, { displayWidth, displayHeight })
    assert.equal(run().state, 'BLOCK')
  }
  Object.assign(s, { width: 240, height: 240, displayWidth: 240, displayHeight: 240 })
  assert.equal(run().state, 'ALLOW')
})

test('a conflicting display axis does not erase the independent limit on the other axis', () => {
  const { p, facts, run } = input()
  const s = facts.video.report.streamInventory[0]
  Object.assign(s, { pixelAspect: '1:1', displayWidth: 320, displayHeight: 17 })
  p.dimensions = { basis: 'DISPLAY', maxWidth: 240, maxHeight: 240 }
  const d = run()
  assert.equal(d.state, 'BLOCK')
  assert.deepEqual(
    d.issues.map((i) => i.code),
    ['LIMIT', 'CONFLICTING_REPORT']
  )
  p.dimensions = { basis: 'ENCODED', maxWidth: 320, maxHeight: 240 }
  assert.equal(run().state, 'ALLOW')
})
