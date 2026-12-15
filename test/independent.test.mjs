import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRegistry, evaluate } from '../dist/index.js'
import { input, cover, time } from './fixtures.mjs'

test('requireQuery cannot create an action or a veto without a requested operation', () => {
  for (const requested of [[], null, {}, ['PUBLISH']]) {
    const { cap, run } = input()
    cap.requested = requested
    cap.requireQuery = true
    cap.account.supports.QUERY = 'UNSUPPORTED'
    const d = run()
    assert.equal(d.state, 'UNRESOLVED')
    assert.deepEqual(d.actions, {})
    assert.equal(d.window, null)
    assert.ok(d.issues.some((i) => i.code === 'INVALID_ACTION'))
    for (const e of Object.values(d.evidence)) assert.deepEqual(e.supports, {})
  }
})

test('a selector plus revision can resolve an explicitly bound account without guessing it', () => {
  const { p, facts, fields, cap } = input()
  const id = cap.stableAccountId
  p.rules.scope.stableAccountId = id
  const registry = createRegistry([p])
  assert.equal(registry.resolve(p.selector, 50, p.revision).reason, 'WRONG_ACCOUNT')
  assert.equal(registry.resolve(p.selector, 50, p.revision, 'other').reason, 'WRONG_ACCOUNT')
  const m = registry.resolve(p.selector, 50, p.revision, id)
  assert.equal(m.ok, true)
  assert.equal(evaluate(m.profile, facts, fields, cap, 50).state, 'ALLOW')
  cap.stableAccountId = cap.account.scope.stableAccountId = 'different'
  assert.equal(evaluate(m.profile, facts, fields, cap, 50).state, 'UNRESOLVED')
})
test('subject selection excludes only proven mismatches, never prefers a narrower rule', () => {
  const { p, cap } = input(),
    id = cap.stableAccountId
  const first = structuredClone(p)
  first.rules.scope.stableAccountId = id
  const other = structuredClone(p)
  other.rules.scope.stableAccountId = 'another'
  for (const choices of [
    [first, other],
    [other, first],
  ]) {
    const registry = createRegistry(choices)
    const result = registry.resolve(p.selector, 50, p.revision, id)
    assert.equal(result.ok, true)
    assert.equal(result.profile.rules.scope.stableAccountId, id)
    assert.equal(registry.resolve(p.selector, 50, p.revision).ok, false)
  }
  for (const second of [p, first]) {
    const result = createRegistry([first, second]).resolve(p.selector, 50, p.revision, id)
    assert.equal(result.reason, 'AMBIGUOUS')
  }
  first.rules.expiresAt = 50
  assert.equal(createRegistry([first, other]).resolve(p.selector, 50, p.revision, id).reason, 'EXPIRED')
})
test('evidence validity does not silently substitute another profile revision', () => {
  const { p } = input(),
    next = structuredClone(p)
  next.revision = 'r2'
  p.rules.expiresAt = next.rules.verifiedAt = 50
  const registry = createRegistry([p, next])
  for (const now of [49, 50]) {
    assert.equal(registry.resolve(p.selector, now).reason, 'AMBIGUOUS')
    assert.equal(registry.resolve(p.selector, now, 'r1').ok, now < 50)
    assert.equal(registry.resolve(p.selector, now, 'r2').ok, now >= 50)
  }
})

test('unknown length metrics do not erase required titles or vice versa', () => {
  for (const title of [undefined, '']) {
    const { p, fields, run } = input()
    p.title.unit = 'UNAVAILABLE'
    if (title === undefined) delete fields.title
    else fields.title = title
    const d = run()
    assert.equal(d.state, 'BLOCK')
    assert.ok(d.issues.some((i) => i.code === 'UNKNOWN_METRIC'))
    assert.ok(d.issues.some((i) => i.code === (title === undefined ? 'MISSING' : 'EMPTY')))
    p.rules.revoked = true
    assert.equal(run().state, 'UNRESOLVED')
  }
  const { p, fields, run } = input()
  delete p.title.required
  fields.title = '12345'
  assert.equal(run().state, 'BLOCK')
  fields.title = '1234'
  assert.equal(run().state, 'UNRESOLVED')
})
test('partial dimension limits retain only independently proven violations', () => {
  for (const slot of ['cover', 'dimensions'])
    for (const key of ['maxWidth', 'maxHeight']) {
      const { p, facts, run } = input()
      facts.cover = cover()
      const actual = key === 'maxWidth' ? 320 : 240
      p[slot] = { [key]: actual - 1, ...(slot === 'dimensions' ? { basis: 'ENCODED' } : {}) }
      assert.equal(createRegistry([p]).resolve(p.selector, 50).ok, false)
      const d = run()
      assert.equal(d.state, 'BLOCK')
      assert.deepEqual(
        d.issues.filter((i) => i.code === 'LIMIT').map((i) => i.actual),
        [actual]
      )
      assert.ok(d.issues.some((i) => i.code === 'DIMENSION_UNKNOWN'))
      assert.equal(d.actions.UPLOAD, slot === 'cover' ? 'ALLOW' : 'BLOCK')
      p[slot][key] = actual
      assert.equal(run().state, 'UNRESOLVED')
      p[slot][key] = actual - 1
      p.rules.expiresAt = 50
      assert.equal(run().state, 'UNRESOLVED')
    }
})
test('unknown rules cannot erase a valid v1 action prohibition', () => {
  const { p, run } = input()
  p.futureLimit = 42
  assert.equal(run().state, 'UNRESOLVED')
  assert.equal(createRegistry([p]).resolve(p.selector, 50).ok, false)
  p.rules.supports.UPLOAD = 'UNSUPPORTED'
  assert.equal(run().state, 'BLOCK')
  p.schema = 'Profile/v2'
  assert.equal(run().state, 'UNRESOLVED')
  p.schema = 'Profile/v1'
  p.rules.revoked = true
  assert.equal(run().state, 'UNRESOLVED')
})

test('display evidence must agree with declared rotation and pixel aspect', () => {
  for (const change of [
    { rotation: 0 },
    { rotation: 45 },
    { rotation: null },
    { rotation: '90' },
    { pixelAspect: '4:3' },
    { pixelAspect: null },
    { displayWidth: 200 },
    { displayHeight: 200 },
  ]) {
    const { p, facts, run } = input()
    p.dimensions = { basis: 'DISPLAY', maxWidth: 240, maxHeight: 320 }
    Object.assign(facts.video.report.streamInventory[0], { rotation: 90, pixelAspect: '1:1' }, change)
    const d = run()
    assert.equal(d.state, 'UNRESOLVED', JSON.stringify(change))
    assert.ok(d.issues.some((i) => i.code === 'CONFLICTING_REPORT'))
    p.dimensions = { basis: 'ENCODED', maxWidth: 320, maxHeight: 240 }
    assert.equal(run().state, 'ALLOW')
  }
})

test('valid display evidence is measured once for each quarter turn', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const { p, facts, run } = input()
    const [w, h] = rotation % 180 ? [240, 320] : [320, 240]
    Object.assign(facts.video.report.streamInventory[0], {
      rotation,
      pixelAspect: '1:1',
      displayWidth: w,
      displayHeight: h,
    })
    p.dimensions = { basis: 'DISPLAY', maxWidth: w, maxHeight: h }
    assert.equal(run().state, 'ALLOW')
    p.dimensions.maxHeight--
    assert.equal(run().state, 'BLOCK')
  }
})

test('an attributed stream duration must be an integer number of known ticks', () => {
  const { facts, p, run } = input(),
    s = facts.video.report.streamInventory[0]
  p.duration = { ...time(5, 2), durationBasis: 'PRIMARY_VIDEO', inclusive: true }
  s.streamDuration = { ...time(1, 3), source: 'duration_ts' }
  for (const base of ['1/25', '0/25', '1/0', null, '1.5/30', '1/30 ', 0]) {
    s.timeBase = base
    assert.equal(run().state, 'UNRESOLVED', String(base))
  }
  for (const base of ['1/3', '2/6', '1/90000']) {
    s.timeBase = base
    assert.equal(run().state, 'ALLOW')
  }
  s.timeBase = '1001/30000'
  s.streamDuration = { ...time(1001, 30), unit: 'ms', source: 'duration_ts' }
  assert.equal(run().state, 'ALLOW')
  s.streamDuration.numerator = '1000'
  assert.equal(run().state, 'UNRESOLVED')
  p.duration.durationBasis = 'CONTAINER'
  assert.equal(run().state, 'BLOCK')
})

test('invalid subjects and unrecognized candidates cannot select a default', () => {
  const { p } = input(),
    one = createRegistry([p])
  for (const id of ['', null, ' A ', ' ']) {
    assert.equal(one.resolve(p.selector, 50, p.revision, id).reason, 'WRONG_ACCOUNT')
  }
  const unknown = structuredClone(p)
  unknown.schema = 'Profile/v2'
  unknown.rules.scope.stableAccountId = 'other'
  assert.equal(createRegistry([unknown, p]).resolve(p.selector, 50, p.revision, 'A').reason, 'AMBIGUOUS')
})
test('additional unknown bounds cannot hide an independent understood bound', () => {
  const { p, fields, run } = input()
  p.title.minLength = 2
  fields.title = 'too long'
  assert.equal(run().state, 'BLOCK')
  fields.title = '12'
  assert.equal(run().state, 'UNRESOLVED')
  p.dimensions = { basis: 'ENCODED', maxWidth: 319, maxHeight: 240, newLimit: 0 }
  assert.equal(run().state, 'BLOCK')
  p.dimensions.basis = 'UNRECOGNIZED'
  assert.equal(run().state, 'UNRESOLVED')
})
test('report the same display conflict once and keep checking unrelated duration', () => {
  const { p, run, facts } = input()
  const s = facts.video.report.streamInventory[0]
  s.rotation = null
  p.dimensions = { basis: 'DISPLAY', maxWidth: 1, maxHeight: 1 }
  p.duration = { ...time(2), durationBasis: 'CONTAINER', inclusive: true }
  const d = run()
  assert.equal(d.state, 'BLOCK')
  assert.deepEqual(d.issues.map((i) => i.path).sort(), [
    'video.report.containerDuration',
    'video.report.streamInventory[0].rotation',
  ])
})
test('an explicit time base constrains exact projected fractions even without a source label', () => {
  const { p, run, facts } = input()
  const s = facts.video.report.streamInventory[0]
  p.duration = { ...time(2), durationBasis: 'PRIMARY_VIDEO', inclusive: true }
  s.timeBase = '1/25'
  s.streamDuration = time(1, 3)
  assert.equal(run().state, 'UNRESOLVED')
  delete s.timeBase
  assert.equal(run().state, 'ALLOW')
})
