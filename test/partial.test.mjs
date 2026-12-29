import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actions, createRegistry, evaluate } from '../dist/index.js'
import { input, cover, time } from './fixtures.mjs'

test('resolution checks all declared actions, including those unused in this request', () => {
  const { p, run } = input()
  const resolve = () => createRegistry([p]).resolve(p.selector, 50)
  for (const bad of [
    { UPLAOD: 'SUPPORTED' },
    { PUBLISH: 'UNKNOWN' },
    { SUBMIT: null },
    { SUBMIT: 'YES' },
    { SUBMIT: false },
    { SUBMIT: [] },
  ]) {
    p.rules.supports = { UPLOAD: 'SUPPORTED', ...bad }
    assert.deepEqual(resolve(), { ok: false, reason: 'INVALID_SUPPORT' })
    assert.equal(run().state, 'ALLOW')
  }
  for (const table of [{}, { SUBMIT: 'UNKNOWN' }, { UPLOAD: 'UNKNOWN' }, { UPLOAD: 'UNSUPPORTED' }]) {
    p.rules.supports = table
    assert.equal(resolve().ok, true)
    assert.equal(run().state, table.UPLOAD === 'UNSUPPORTED' ? 'BLOCK' : 'UNRESOLVED')
  }
})

test('an invalid support value is diagnosed only on that action and never replaces a valid veto', () => {
  for (const role of ['rules', 'account', 'adapter'])
    for (const action of actions) {
      const { p, cap, facts, fields, run } = input()
      const sources = { rules: p.rules, adapter: cap.adapter, account: cap.account }
      cap.requested = [...actions].reverse()
      fields.scheduleAt = 70
      fields.visibility = 'PRIVATE'
      facts.cover = cover()
      for (const source of Object.values(sources))
        source.supports = Object.fromEntries(actions.map(key => [key, 'SUPPORTED']))
      sources[role].supports[action] = 'YES'
      const d = run()
      assert.equal(d.state, 'UNRESOLVED')
      assert.equal(d.evidence[role].supports[action], 'UNKNOWN')
      assert.deepEqual(
        d.issues.map((i) => [i.path, i.code, i.scope]),
        [[role + '.' + action, 'INVALID_SUPPORT', action]]
      )
      for (const key of actions) assert.equal(d.actions[key], key === action ? 'UNRESOLVED' : 'ALLOW')
      const other = role === 'rules' ? cap.account : p.rules
      other.supports[action] = 'UNSUPPORTED'
      assert.equal(run().actions[action], 'BLOCK')
      sources[role].revoked = true
      assert.ok(run().issues.every((i) => i.code !== 'INVALID_SUPPORT'))
    }
})

test('a malformed action table cannot hide a current rule or establish an action window', () => {
  for (const bad of [undefined, null, false, [], 1, 'yes']) {
    const { p, facts, fields, cap, run } = input()
    cap.requested = ['UPLOAD', 'QUERY']
    if (bad === undefined) delete p.rules.supports
    else p.rules.supports = bad
    assert.equal(createRegistry([p]).resolve(p.selector, 50).ok, false)
    const clean = run()
    assert.equal(clean.window, null)
    assert.equal(clean.state, 'UNRESOLVED')
    assert.equal(clean.evidence.rules.reason, 'MISSING_EVIDENCE')
    fields.title = '标题超过限制'
    const d = run()
    assert.deepEqual(d.actions, { UPLOAD: 'BLOCK', QUERY: 'UNRESOLVED' })
    assert.equal(d.state, 'BLOCK')
    assert.equal(d.window, null)
    assert.ok(d.issues.some((i) => i.path === 'title' && i.code === 'LIMIT'))
    assert.deepEqual(evaluate(...JSON.parse(JSON.stringify([p, facts, fields, cap, 50]))), d)
  }
})

test('missing rule support does not erase independent media, declaration or cover constraints', () => {
  const { p, cap, facts, run } = input()
  delete p.rules.supports
  cap.requested = ['QUERY', 'UPLOAD']
  facts.cover = cover()
  p.cover.maxWidth = 319
  assert.deepEqual(run().actions, { UPLOAD: 'UNRESOLVED', QUERY: 'UNRESOLVED', COVER: 'BLOCK' })
  p.dimensions = { basis: 'ENCODED', maxHeight: 239, maxWidth: 320 }
  p.duration = { ...time(1), inclusive: true, durationBasis: 'PRIMARY_VIDEO' }
  p.declarationRequired = true
  const d = run()
  assert.equal(d.actions.UPLOAD, 'BLOCK')
  assert.deepEqual(
    d.issues
      .filter((i) => i.state === 'BLOCK')
      .map((i) => i.path)
      .sort(),
    [
      'cover.report.streamInventory[0].width',
      'declaration',
      'video.report.streamInventory[0].height',
      'video.report.streamInventory[0].streamDuration',
    ]
  )
})

test('invalid identity, time or scope still disqualifies old limits even with a missing table', () => {
  for (const change of [
    (p) => (p.schema = 'Profile/v2'),
    (p) => (p.revision = ''),
    (p) => (p.rules.source = ''),
    (p) => (p.rules.revoked = true),
    (p) => (p.rules.verifiedAt = 51),
    (p) => (p.rules.expiresAt = 50),
    (p) => (p.rules.scope.entry = 'elsewhere'),
    (p) => (p.rules.scope.stableAccountId = 'someone-else'),
    (p) => (p.rules.extraConstraint = true),
  ]) {
    const { p, fields, run } = input()
    fields.title = '标题超过限制'
    delete p.rules.supports
    change(p)
    const d = run()
    assert.equal(d.state, 'UNRESOLVED', String(change))
    assert.equal(d.window, null)
    assert.deepEqual(d.measurements, [])
  }
})

test('an omitted angle cannot make an unsupported display axis usable when encoded dimensions are incomplete', () => {
  for (const axis of ['width', 'height'])
    for (const missing of [undefined, null, 0, -1, '240']) {
      const { p, facts, run } = input()
      p.dimensions = { basis: 'DISPLAY', maxWidth: 240, maxHeight: 240 }
      const s = facts.video.report.streamInventory[0]
      Object.assign(s, { width: 320, height: 320, pixelAspect: '1:1', displayWidth: 240, displayHeight: 240 })
      if (missing === undefined) delete s[axis]
      else s[axis] = missing
      const d = run()
      assert.equal(d.state, 'UNRESOLVED')
      assert.ok(d.issues.every((i) => i.code === 'CONFLICTING_REPORT'))
      assert.deepEqual(
        d.measurements.map((m) => m.path),
        ['title']
      )
      delete p.dimensions
      assert.equal(run().state, 'ALLOW')
    }
})

test('partial display data preserves an independently attributable violation without guessing orientation', () => {
  const { p, facts, run } = input()
  const s = facts.video.report.streamInventory[0]
  p.dimensions = { basis: 'DISPLAY', maxWidth: 240, maxHeight: 240 }
  s.height = null
  const d = run()
  assert.equal(d.state, 'BLOCK')
  assert.deepEqual(
    d.issues.map((i) => [i.path, i.code]),
    [
      ['video.report.streamInventory[0].displayWidth', 'CONFLICTING_REPORT'],
      ['video.report.streamInventory[0].displayHeight', 'LIMIT'],
    ]
  )
  s.width = null
  assert.equal(run().state, 'UNRESOLVED')
  s.width = 320
  s.height = 240
  assert.equal(run().state, 'BLOCK')
})
