import assert from 'node:assert/strict'
import test from 'node:test'
import { createRegistry, evaluate, evaluateVerified } from '../dist/index.js'
import current from './current.json' with { type: 'json' }
import { input } from './fixtures.mjs'

const bad = 'a\0b'
function fixture() {
  const { p, cap, fields } = input()
  cap.requireQuery = true
  return {
    p, cap, fields,
    run: (evaluateWith = evaluateVerified) => evaluateWith(p, current, fields, cap, 50),
    resolve: () => createRegistry([p]).resolve(p.selector, 50, p.revision, cap.stableAccountId),
  }
}

test('agreement cannot turn an invalid target identity into current authority', () => {
  for (const key of ['platform', 'entry', 'stableAccountId']) {
    const { p, cap, run, resolve } = fixture()
    if (key === 'stableAccountId') cap.stableAccountId = bad
    else p.selector[key] = bad
    for (const evidence of [p.rules, cap.adapter, cap.account]) evidence.scope[key] = bad
    assert.equal(run(evaluate).state, 'ALLOW', key)
    const d = run()
    assert.equal(d.state, 'UNRESOLVED', key)
    assert.equal(d.actions.QUERY, 'UNRESOLVED', key)
    assert.equal(d.window, null, key)
    assert.equal(resolve().ok, false, key)
  }
})

test('an invalid subject cannot select generic rules or eliminate ambiguous candidates', () => {
  const { p, cap, resolve } = fixture()
  cap.stableAccountId = bad
  assert.deepEqual(resolve(), { ok: false, reason: 'WRONG_ACCOUNT' })
  const other = structuredClone(p)
  other.rules.scope.stableAccountId = bad
  assert.deepEqual(createRegistry([p, other]).resolve(p.selector, 50, p.revision, 'ab'), {
    ok: false, reason: 'AMBIGUOUS',
  })
})

test('an invalid profile or evidence identity cannot support or prohibit an action', () => {
  for (const role of ['profile', 'rules', 'adapter', 'account']) {
    for (const key of role === 'profile' ? ['revision'] : ['source', 'revision']) {
      const { p, cap, run, resolve } = fixture()
      const source = role === 'profile' ? 'rules' : role
      const evidence = source === 'rules' ? p.rules : cap[source]
      const label = role + '.' + key
      if (role === 'profile') p.revision = bad
      else evidence[key] = bad
      assert.equal(run(evaluate).state, 'ALLOW', label)
      if (source === 'rules') assert.equal(resolve().ok, false, label)
      evidence.supports.UPLOAD = 'UNSUPPORTED'
      const d = run()
      assert.equal(d.state, 'UNRESOLVED', label)
      assert.equal(d.window, null, label)
      assert.equal(d.evidence[source].supports.UPLOAD, 'UNKNOWN', label)
      const independent = source === 'adapter' ? cap.account : cap.adapter
      independent.supports.UPLOAD = 'UNSUPPORTED'
      assert.equal(run().state, 'BLOCK', label)
    }
  }
})

test('invalid visibility affects only its action and free text is preserved', () => {
  const { fields, cap, run } = fixture()
  fields.title = bad
  cap.stableAccountId = cap.account.scope.stableAccountId = 'Account-甲'
  fields.visibility = 'PRIVATE'
  assert.equal(run().state, 'ALLOW')
  fields.visibility = bad
  assert.equal(run(evaluate).state, 'ALLOW')
  const d = run()
  assert.equal(d.state, 'UNRESOLVED')
  assert.equal(d.actions.VISIBILITY, 'UNRESOLVED')
  assert.equal(d.actions.QUERY, 'ALLOW')
  assert.equal(d.actions.UPLOAD, 'ALLOW')
  assert.equal(d.measurements.find(m => m.path === 'title').actual, 3)
})

test('an uninterpretable account binding cannot resolve a conflict in favor of generic rules', () => {
  const { p, cap } = fixture()
  for (const [name, change, reason] of [
    ['source', e => e.source = bad, 'MISSING_EVIDENCE'],
    ['revision', e => e.revision = bad, 'MISSING_EVIDENCE'],
    ['unknown evidence', e => e.futurePolicy = true, 'UNKNOWN_EVIDENCE'],
    ['unknown scope', e => e.scope.allSubjects = true, 'UNKNOWN_SCOPE'],
    ['inconsistent scope', e => e.scope.entry = 'other-entry', 'WRONG_SCOPE'],
  ]) {
    const other = structuredClone(p)
    other.rules.scope.stableAccountId = 'other'
    other.rules.supports.UPLOAD = 'UNSUPPORTED'
    change(other.rules)
    const lookup = (profiles, id) => createRegistry(profiles).resolve(p.selector, 50, p.revision, id)
    assert.deepEqual(lookup([other], 'other'), { ok: false, reason }, name)
    for (const profiles of [[p, other], [other, p]]) {
      assert.deepEqual(lookup(profiles, cap.stableAccountId), { ok: false, reason: 'AMBIGUOUS' }, name)
    }
  }
})

test('unrelated account bindings stay disjoint regardless of evidence dates and action status', () => {
  const { p, cap } = fixture()
  const other = structuredClone(p)
  other.rules.scope.stableAccountId = 'other'
  other.rules.supports.UPLOAD = 'UNSUPPORTED'
  other.rules.expiresAt = 50
  const registry = createRegistry([p, other])
  for (const now of [49, 50]) {
    const lookup = id => registry.resolve(p.selector, now, p.revision, id)
    assert.deepEqual(lookup(cap.stableAccountId), { ok: true, profile: p })
    assert.deepEqual(lookup('other'), { ok: false, reason: 'AMBIGUOUS' })
  }
})
