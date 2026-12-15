import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRegistry, digest, evaluate } from '../dist/index.js'
import { input, time } from './fixtures.mjs'

const replay = (value) => JSON.parse(JSON.stringify(value))

test('a generic rule cannot be selected using an unreplayable account identifier', () => {
  const { p, cap, run } = input()
  const registry = createRegistry([p])
  for (const id of ['\ud800', 'account-\udc00']) {
    cap.stableAccountId = id
    assert.throws(() => registry.resolve(p.selector, 50, undefined, id), {
      name: 'TypeError',
      message: 'INVALID_UNICODE',
    })
    assert.throws(run, { name: 'TypeError', message: 'INVALID_UNICODE' })
  }
})

test('revision and subject follow the same JSON contract as the selector', () => {
  const { p, cap, run } = input()
  const registry = createRegistry([p])
  for (const bad of ['r\ud800', new Date(0), Symbol('id'), 1n, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => registry.resolve(p.selector, 50, bad), TypeError)
    assert.throws(() => registry.resolve(p.selector, 50, 'r1', bad), TypeError)
  }
  cap.account.scope.stableAccountId = cap.stableAccountId = '作者🎥'
  assert.equal(registry.resolve(p.selector, 50, undefined, cap.stableAccountId).ok, true)
  assert.equal(run().state, 'ALLOW')
  assert.equal(registry.resolve(p.selector, 50, 'r1', null).reason, 'WRONG_ACCOUNT')
  assert.equal(registry.resolve(p.selector, 50, 'r1', '').reason, 'WRONG_ACCOUNT')
  assert.equal(registry.resolve(p.selector, 50, '').reason, 'NO_MATCH')
})

test('resolved snapshots stay frozen at every level and editable copies stay independent', () => {
  const { p } = input()
  const selected = createRegistry([p]).resolve(p.selector, 50)
  assert.equal(selected.ok, true)
  const saved = selected.profile
  for (const obj of [
    saved,
    saved.selector,
    saved.rules,
    saved.rules.scope,
    saved.rules.supports,
    saved.title,
  ])
    assert.ok(Object.isFrozen(obj))
  const draft = structuredClone(saved)
  draft.rules.supports.UPLOAD = 'UNSUPPORTED'
  draft.title.max = 7
  assert.deepEqual(saved, p)
})

for (const basis of ['PRIMARY_VIDEO', 'CONTAINER'])
  test(basis + ' findings and measurements are independent before and after replay', () => {
    const { p, run } = input()
    p.duration = { ...time(1), inclusive: true, durationBasis: basis }
    for (const edit of ['finding', 'measurement']) {
      const live = run(),
        saved = replay(live)
      for (const d of [live, saved]) {
        const finding = d.issues.find((i) => i.code === 'LIMIT')
        const measurement = d.measurements.find((m) => m.basis === basis)
        assert.notEqual(finding.actual, measurement.actual)
        assert.notEqual(finding.limit, measurement.limit)
        const [target, other] = edit === 'finding' ? [finding, measurement] : [measurement, finding]
        const previous = replay(other)
        target.actual.numerator = '0'
        target.limit.numerator = '9'
        assert.deepEqual(other, previous)
      }
      assert.deepEqual(live, saved)
    }
    assert.equal(run().state, 'BLOCK')
  })

test('signed zero has the same representation in a fresh decision, registry result and JSON replay', () => {
  const { p, cap, facts, fields } = input()
  const s = facts.video.report.streamInventory[0]
  s.index = -0
  p.title.max = -0
  p.dimensions = { basis: 'ENCODED', maxWidth: 1, maxHeight: 1 }
  for (const e of [p.rules, cap.account, cap.adapter]) e.verifiedAt = -0
  const args = [p, facts, fields, cap, -0]
  const d = evaluate(...args)
  const restored = evaluate(...replay(args))
  assert.equal(d.state, 'BLOCK')
  assert.equal(digest(d), digest(restored))
  assert.deepEqual(d, restored)
  assert.deepEqual(d, replay(d))
  const saved = createRegistry([p]).resolve(p.selector, 0).profile
  assert.deepEqual(saved, replay(p))
  assert.ok(Object.is(p.title.max, -0))
  assert.ok(Object.is(s.index, -0))
})
