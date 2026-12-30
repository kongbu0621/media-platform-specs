import { test } from 'node:test'
import assert from 'node:assert/strict'
import { check } from '@kongbu0621/media-quality-core'
import current from './current.json' with { type: 'json' }
import { evaluate, evaluateVerified } from '../dist/index.js'
import { input } from './fixtures.mjs'

// FULL inspection snapshots of a generated MP4 and PNG. No decoder is
// needed here. The inspector owns all policy versions and evidence checks.
function sample() {
  const { p, cap, fields } = input()
  const facts = structuredClone(current)
  const run = (fn = evaluateVerified) => fn(p, facts, fields, cap, 50)
  return { p, cap, facts, run }
}
test('current evidence uses the same rule interpreter, measurements and digests', () => {
  const { run } = sample()
  assert.equal(run().state, 'ALLOW')
  assert.deepEqual(run(), run(evaluate))
})
test('Matroska rotation evidence gates fresh writes without changing projection or lookup', () => {
  for (const format of ['matroska,webm', 'webm,matroska', 'matroska', 'webm']) {
    const { p, facts, cap, run } = sample()
    const { report } = facts.video
    report.format = format
    delete report.containerIntegrity
    p.dimensions = { basis: 'DISPLAY', maxWidth: 320, maxHeight: 240 }
    cap.requireQuery = true
    const prior = run(evaluate)
    assert.equal(prior.state, 'ALLOW')
    for (const version of [undefined, 0, 2]) {
      if (version !== undefined) report.videoDisplayVersion = version
      const stale = run()
      if (version === undefined) assert.equal(stale.inputDigest, prior.inputDigest)
      assert.equal(stale.actions.UPLOAD, 'UNRESOLVED')
      assert.equal(stale.actions.QUERY, 'ALLOW')
      assert.ok(stale.issues.some(i => i.path === 'video.report.videoDisplayVersion' &&
        i.code === 'FRAME_GEOMETRY_RECHECK_REQUIRED'))
      assert.ok(!stale.measurements.some(m => m.path.startsWith('video.')))
      assert.ok(stale.measurements.some(m => m.path.startsWith('cover.')))
    }
    report.videoDisplayVersion = 1
    Object.assign(report.streamInventory[0], { rotation: 90, displayWidth: 240, displayHeight: 320 })
    const updated = run()
    assert.equal(updated.state, 'BLOCK')
    assert.notEqual(updated.inputDigest, prior.inputDigest)
    const limit = updated.issues.find(i => i.code === 'LIMIT')
    assert.equal(limit.path, 'video.report.streamInventory[0].displayHeight')
    assert.equal(limit.actual, 320)
    p.dimensions.basis = 'ENCODED'
    assert.equal(run().state, 'ALLOW')
  }
})
test('a decoder that could not start leaves only dependent actions unresolved', () => {
  for (const role of ['video', 'cover']) {
    const { facts, run } = sample()
    const { report } = facts[role]
    const failure = { status: 'INCOMPLETE', reason: 'TOOL_UNAVAILABLE' }
    Object.assign(report, failure)
    Object.assign(report.checkedStreams[0], failure, { exitCode: null, frames: 0, range: null })
    const decision = run()
    assert.equal(decision.state, 'UNRESOLVED')
    assert.equal(decision.actions.COVER, 'UNRESOLVED')
    assert.equal(decision.actions.UPLOAD, role === 'video' ? 'UNRESOLVED' : 'ALLOW')
    assert.ok(decision.issues.some(issue => issue.path === role + '.report.status' && issue.code === failure.reason))
    assert.ok(!decision.issues.some(issue => issue.code === 'DAMAGED'))
  }
})
test('a legacy DECODE label needs an attempted decode before it can establish damage', () => {
  const { facts, run, cap } = sample()
  cap.requireQuery = true
  const { report } = facts.video
  Object.assign(report, { status: 'INVALID', reason: 'DECODE' })
  for (const stream of report.streamInventory) delete stream.geometryFrames
  for (const row of report.checkedStreams)
    Object.assign(row, { status: 'INCOMPLETE', reason: 'TOOL_UNAVAILABLE', frames: 0, exitCode: null, range: null })

  const historical = run(evaluate)
  assert.ok(historical.issues.some(i => i.code === 'DAMAGED'))
  const pending = run()
  assert.equal(check(report).state, pending.actions.UPLOAD)
  assert.equal(pending.inputDigest, historical.inputDigest)
  assert.equal(pending.state, 'UNRESOLVED')
  assert.equal(pending.actions.UPLOAD, 'UNRESOLVED')
  assert.equal(pending.actions.QUERY, 'ALLOW')
  assert.ok(pending.issues.some(i => i.path === 'video.report.reason' && i.code === 'CONFLICTING_REPORT'))
  assert.ok(!pending.issues.some(i => i.code === 'DAMAGED' || i.state === 'BLOCK'))
  assert.ok(!pending.measurements.some(m => m.path.startsWith('video.')))
  assert.ok(pending.measurements.some(m => m.path.startsWith('cover.')))

  const audio = report.streamInventory.find(s => s.kind === 'audio')
  const track = report.checkedStreams.find(row => row.index === audio.index)
  Object.assign(track, { status: 'INVALID', reason: 'DECODE_ERROR', exitCode: 1 })
  const damaged = run()
  assert.equal(check(report).state, damaged.actions.UPLOAD)
  assert.equal(damaged.actions.UPLOAD, 'BLOCK')
  assert.equal(damaged.actions.QUERY, 'ALLOW')
  assert.ok(damaged.issues.some(i => i.path === 'video.report.status' && i.code === 'DECODE' && i.state === 'BLOCK'))
})
test('remote draft needs independent rules, adapter and account evidence', () => {
  const { p, cap, run } = sample()
  cap.requested = ['UPLOAD', 'DRAFT']
  cap.requireQuery = true
  const sources = [p.rules, cap.adapter, cap.account]
  for (const source of sources) assert.equal(source.supports.DRAFT, undefined)
  assert.equal(run().actions.DRAFT, 'UNRESOLVED')
  for (const source of sources) source.supports.DRAFT = 'SUPPORTED'
  assert.equal(run().state, 'ALLOW')
  for (const source of sources) {
    for (const [value, result] of [[null, 'UNRESOLVED'], ['UNKNOWN', 'UNRESOLVED'], ['UNSUPPORTED', 'BLOCK']]) {
      if (value === null) delete source.supports.DRAFT
      else source.supports.DRAFT = value
      const d = run()
      assert.equal(d.actions.DRAFT, result)
      assert.equal(d.state, result)
      assert.equal(d.actions.UPLOAD, 'ALLOW')
      assert.equal(d.actions.QUERY, 'ALLOW')
    }
    cap.requested = ['UPLOAD', 'SUBMIT']
    assert.equal(run().state, 'ALLOW')
    assert.equal(run().actions.DRAFT, undefined)
    cap.requested = ['UPLOAD', 'DRAFT']
    source.supports.DRAFT = 'SUPPORTED'
  }
})
test('projection remains replayable but cannot authorize a new write', () => {
  const { p, cap, fields, facts, run } = input()
  assert.equal(run().state, 'ALLOW')
  assert.equal(evaluateVerified(p, facts, fields, cap, 50).state, 'UNRESOLVED')
})
test('obsolete, incomplete and inconsistent cover evidence cannot impose a platform limit', () => {
  for (const change of [
    r => r.imageCheckVersion--, r => r.imageCheckVersion++, r => delete r.imageCheckVersion,
    r => delete r.tools.binding, r => delete r.imageDisplayVersion,
    r => r.streamInventory[0].rotation = 90, r => r.toolchainDigest = 'd'.repeat(64),
    r => r.requireNewFeature = true, r => r.diagnostics = { future: 1 },
  ]) {
    const { facts, cap, p, run } = sample()
    cap.requireQuery = true
    p.cover.maxWidth = 1
    change(facts.cover.report)
    const verdict = run()
    assert.equal(verdict.state, 'UNRESOLVED')
    assert.equal(verdict.actions.COVER, 'UNRESOLVED')
    assert.equal(verdict.actions.QUERY, 'ALLOW')
    assert.ok(!verdict.measurements.some(m => m.path.startsWith('cover')))
  }
})
test('byte and size bindings, full geometry and independent prohibitions apply to writes', () => {
  for (const edit of [
    f => f.video.byteLength++, f => f.video.sha256 = '0'.repeat(64),
    f => delete f.video.report.streamInventory[0].geometryFrames,
  ]) {
    const { facts, cap, run } = sample()
    edit(facts)
    assert.notEqual(run().actions.UPLOAD, 'ALLOW')
    cap.adapter.supports.UPLOAD = 'UNSUPPORTED'
    assert.equal(run().state, 'BLOCK')
    cap.requested = ['QUERY']
    assert.equal(run().state, 'ALLOW')
  }
})

for (const role of ['video', 'cover']) {
  test('verified evidence names the selected ' + role + ' field or its actual report field', () => {
    for (const [edit, path, code] of [
      [a => a.primary = 1, 'primary', 'VIDEO_MISSING'],
      [a => a.primary = -1, 'primary', 'BINDING'],
      [a => delete a.primary, 'primary', 'BINDING'],
      [a => delete a.sha256, 'sha256', 'BINDING'],
      [a => delete a.byteLength, 'byteLength', 'BINDING'],
      [a => a.sha256 = 'bad', 'sha256', 'BINDING'],
      [a => a.byteLength = 0, 'byteLength', 'BINDING'],
      [a => a.byteLength++, 'report.byteLength', 'BINDING'],
      [a => a.sha256 = '0'.repeat(64), 'report.inputSha256', 'BINDING'],
      [a => a.report.schema = 'Inspection/v2', 'report.schema', 'BINDING'],
      [a => a.report.extension = true, 'report', 'UNKNOWN_FIELD'],
      [a => delete a.report, 'report', 'INVALID_REPORT'],
      [a => delete a.report.tools.binding, 'report.tools.binding', 'CONTEXT_MISMATCH'],
      [a => a.report.streamInventory[0].rotation = 45, 'report.streamInventory[0]', 'DISPLAY_CONFLICT'],
    ]) {
      const { facts, cap, run } = sample()
      cap.requireQuery = true
      edit(facts[role])
      const d = run()
      assert.equal(d.state, 'UNRESOLVED', String(edit))
      assert.equal(d.actions.QUERY, 'ALLOW')
      assert.equal(d.actions.UPLOAD, role === 'video' ? 'UNRESOLVED' : 'ALLOW')
      assert.equal(d.issues.find(issue => issue.code === code)?.path, role + '.' + path, String(edit))
      assert.ok(!d.measurements.some(m => m.path.startsWith(role + '.')))
    }
  })
}

test('platform limits evolve independently of current inspection evidence', () => {
  const { p, run } = sample()
  p.cover.maxWidth = 319
  const old = run()
  assert.equal(old.state, 'BLOCK')
  p.revision = 'r2'
  p.cover.maxWidth = 320
  const next = run()
  assert.equal(next.state, 'ALLOW')
  assert.notEqual(old.profileDigest, next.profileDigest)
  assert.equal(old.inputDigest, next.inputDigest)
})
test('optional diagnostics are bound, never interpreted as permission', () => {
  const { facts, run } = sample()
  const old = run()
  facts.cover.report.diagnostics = { note: '检查完成' }
  assert.equal(run().state, 'ALLOW')
  assert.notEqual(run().inputDigest, old.inputDigest)
  delete facts.cover.report.imageCheckVersion
  assert.equal(run().state, 'UNRESOLVED')
})

test('formal evidence rejects unknown asset instructions without suppressing an independent query', () => {
  for (const key of ['video', 'cover']) {
    const { facts, cap, run } = sample()
    cap.requireQuery = true
    facts[key].futureInstruction = { override: true }
    const result = run()
    assert.equal(result.state, 'UNRESOLVED')
    assert.equal(result.actions.QUERY, 'ALLOW')
    assert.ok(result.issues.some(i => i.path === key && i.code === 'UNKNOWN_FIELD'))
    assert.ok(!result.measurements.some(m => m.path.startsWith(key)))
    delete facts[key].futureInstruction
    assert.equal(run().state, 'ALLOW')
  }
})

test('a damaged file and missing stream evidence keep their separate certainty', () => {
  const { facts, run } = sample()
  Object.assign(facts.cover.report, {
    status: 'INVALID', reason: 'PROBE_ERROR', inventoryComplete: false, streamInventory: [], checkedStreams: []
  })
  const result = run()
  assert.equal(result.state, 'BLOCK')
  assert.equal(result.issues.find(i => i.code === 'PROBE_ERROR')?.state, 'BLOCK')
  assert.equal(result.issues.find(i => i.code === 'STREAM_SET')?.state, 'UNRESOLVED')
  facts.cover.report.inspector = 'past'
  assert.equal(run().state, 'UNRESOLVED')
})

test('ordinary null-prototype diagnostic maps replay with the same digest and still reject non-data', () => {
  const { facts, run } = sample()
  const notes = Object.assign(Object.create(null), { note: 'decoder note' })
  facts.cover.report.diagnostics = notes
  const original = run()
  assert.equal(original.state, 'ALLOW')
  facts.cover.report.diagnostics = { ...notes }
  assert.deepEqual(run(), original)
  facts.cover.report.diagnostics = Object.create({ note: 'inherited' })
  assert.throws(() => run(), /JSON_OBJECT_REQUIRED/)
  let reads = 0
  Object.defineProperty(notes, 'note', { enumerable: true, get() { reads++; return 'never' } })
  facts.cover.report.diagnostics = notes
  assert.throws(() => run(), /JSON_DATA_REQUIRED/)
  assert.equal(reads, 0)
})

test('formal writes reject unrecognized action keys while independent queries and replay retain scope', () => {
  for (const role of ['rules', 'adapter', 'account']) {
    const { p, cap, run } = sample()
    const source = role === 'rules' ? p.rules : cap[role]
    cap.requireQuery = true
    source.supports.UPLAOD = 'UNSUPPORTED'
    assert.equal(run(evaluate).state, 'ALLOW')
    const result = run()
    assert.equal(result.state, 'UNRESOLVED')
    assert.equal(result.actions.UPLOAD, 'UNRESOLVED')
    assert.equal(result.actions.QUERY, 'ALLOW')
    assert.ok(result.issues.some(i => i.path === role + '.supports' && i.code === 'UNKNOWN_FIELD'))
    source.supports.UPLOAD = 'UNSUPPORTED'
    assert.equal(run().state, 'BLOCK')
    cap.requested = ['QUERY']
    assert.equal(run().state, 'ALLOW')
    delete source.supports.UPLAOD
    source.supports.UPLOAD = 'SUPPORTED'
    cap.requested = ['UPLOAD']
    assert.equal(run().state, 'ALLOW')
  }
})
