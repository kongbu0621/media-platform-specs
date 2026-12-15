import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRegistry, evaluate, exampleCapabilities, exampleProfiles } from '../dist/index.js'

const time = (n, d = 1) => ({ unit: 's', numerator: String(n), denominator: String(d) })
function media(sha = 'a'.repeat(64)) {
  return {
    sha256: sha,
    byteLength: 42,
    primary: 0,
    report: {
      schema: 'Inspection/v1',
      status: 'COMPLETE',
      mode: 'FULL',
      inputSha256: sha,
      byteLength: 42,
      configDigest: '1'.repeat(64),
      toolchainDigest: '2'.repeat(64),
      format: 'mov',
      inventoryComplete: true,
      containerDuration: time(3),
      streamInventory: [
        {
          index: 0,
          kind: 'video',
          attached: false,
          width: 320,
          height: 240,
          displayWidth: 240,
          displayHeight: 320,
          streamDuration: time(2),
        },
      ],
      checkedStreams: [
        { index: 0, status: 'COMPLETE', mode: 'FULL', reason: 'EOF', exitCode: 0, frames: 50 },
      ],
    },
  }
}
function cover() {
  const result = media('b'.repeat(64))
  result.report.format = 'png_pipe'
  result.report.checkedStreams[0].frames = 1
  return result
}
function input(i = 0) {
  const p = exampleProfiles()[i],
    cap = exampleCapabilities(p, 'account-1'),
    facts = { video: media() },
    fields = { title: '北碚游' }
  cap.requested = ['UPLOAD']
  return { p, cap, facts, fields, run: (now = 50) => evaluate(p, facts, fields, cap, now) }
}
const states = ['SUPPORTED', 'UNKNOWN', 'UNSUPPORTED']

test('selector is exact, unambiguous and immutable across revisions', () => {
  const { p } = input()
  const next = { ...structuredClone(p), revision: 'r2' }
  next.title.max = 2
  const reg = createRegistry([p, next])
  assert.equal(reg.resolve(p.selector, 0).reason, 'AMBIGUOUS')
  assert.equal(reg.resolve({ ...p.selector, region: 'else' }, 10).reason, 'NO_MATCH')
  const a = reg.resolve(p.selector, 50, 'r1').profile,
    b = reg.resolve(p.selector, 50, 'r2').profile
  assert.throws(() => {
    a.title.max = 5
  }, TypeError)
  p.title.max = 42
  const { facts, fields, cap } = input()
  assert.deepEqual(
    [a, b].map((rule) => evaluate(rule, facts, fields, cap, 50).state),
    ['ALLOW', 'BLOCK']
  )
  assert.equal(createRegistry([{ ...p, schema: 'Profile/v2' }]).resolve(p.selector, 50).reason, 'BAD_VERSION')
  assert.equal(reg.resolve(p.selector, p.rules.expiresAt, 'r1').reason, 'EXPIRED')
})
test('all 27 intersections, including veto over unknown', () => {
  const counts = { ALLOW: 0, BLOCK: 0, UNRESOLVED: 0 }
  for (const a of states)
    for (const b of states)
      for (const c of states) {
        const { p, cap, run } = input()
        p.rules.supports.UPLOAD = a
        cap.adapter.supports.UPLOAD = b
        cap.account.supports.UPLOAD = c
        const expected = [a, b, c].includes('UNSUPPORTED')
          ? 'BLOCK'
          : [a, b, c].includes('UNKNOWN')
            ? 'UNRESOLVED'
            : 'ALLOW'
        const result = run()
        assert.equal(result.state, expected)
        assert.equal(result.actions.UPLOAD, expected)
        counts[result.state]++
      }
  assert.deepEqual(counts, { ALLOW: 1, BLOCK: 19, UNRESOLVED: 7 })
})
test('source revocation, scope, version, start and expiry for every source', () => {
  for (let i = 0; i < 3; i++)
    for (const change of [
      (e) => (e.revoked = true),
      (e) => (e.scope.entry = 'other'),
      (e) => (e.scope.platform = 'other'),
      (e) => (e.revision = ''),
      (e) => (e.verifiedAt = 51),
      (e) => (e.expiresAt = 50),
      (e) => delete e.verifiedAt,
      (e) => delete e.supports.UPLOAD,
    ]) {
      const { p, cap, run } = input()
      change([p.rules, cap.adapter, cap.account][i])
      assert.equal(run().state, 'UNRESOLVED')
    }
  const { p, cap, run } = input()
  p.rules.scope = {}
  cap.adapter.scope = {}
  assert.equal(run().state, 'ALLOW')
  cap.account.scope.stableAccountId = 'account-2'
  assert.equal(run().state, 'UNRESOLVED')
})
test('intersection uses UTC ms, time alone does not alter digest', () => {
  const { p, cap, run } = input()
  p.rules.expiresAt = 100
  cap.adapter.expiresAt = 80
  cap.account.expiresAt = 90
  cap.account.verifiedAt = 20
  assert.deepEqual(run().window, { startsAt: 20, expiresAt: 80 })
  assert.deepEqual(
    [19, 20, 79, 80, 100].map((t) => run(t).state),
    ['UNRESOLVED', 'ALLOW', 'ALLOW', 'UNRESOLVED', 'UNRESOLVED']
  )
  assert.equal(run(20).capabilityDigest, run(79).capabilityDigest)
})
test('query is optional only when not required, upload never grants submit', () => {
  const { cap, run } = input()
  delete cap.account.supports.QUERY
  cap.account.supports.SUBMIT = 'UNSUPPORTED'
  assert.deepEqual(run().actions, { UPLOAD: 'ALLOW' })
  cap.requireQuery = true
  assert.equal(run().state, 'UNRESOLVED')
  assert.equal(run().actions.UPLOAD, 'ALLOW')
  cap.requested = ['SUBMIT']
  assert.equal(run().state, 'BLOCK')
})
test('final text uses original bytes and code points without normalizing', () => {
  for (const [title, points, bytes] of [
    ['北碚游', 3, 9],
    ['😀', 1, 4],
    ['é', 1, 2],
    ['e\u0301', 2, 3],
    [' a\r\n', 4, 4],
    ['😀😀', 2, 8],
  ]) {
    for (const i of [0, 1]) {
      const { fields, run } = input(i)
      fields.title = title
      const d = run()
      assert.equal(d.measurements[0].actual, i ? bytes : points)
      assert.equal(d.state, (i ? bytes > 8 : points > 4) ? 'BLOCK' : 'ALLOW')
      assert.equal(fields.title, title)
    }
  }
  const { fields, run, p } = input()
  delete fields.title
  assert.equal(run().issues[0].code, 'MISSING')
  fields.title = ''
  assert.equal(run().issues[0].code, 'EMPTY')
  fields.title = 'abcd'
  p.title.inclusive = false
  assert.equal(run().state, 'BLOCK')
  p.title.unit = 'characters'
  assert.equal(run().state, 'UNRESOLVED')
})
test('duration uses exact cross products, open and closed bounds', () => {
  const { facts, p, run } = input()
  p.duration = { ...time(100000001, 100000000), durationBasis: 'PRIMARY_VIDEO', inclusive: true }
  const row = facts.video.report.streamInventory[0]
  row.streamDuration = time(100000000, 99999999)
  assert.equal(run().state, 'BLOCK')
  Object.assign(p.duration, time(100000000, 99999999))
  row.streamDuration = time(100000001, 100000000)
  assert.equal(run().state, 'ALLOW')
  Object.assign(p.duration, time(2))
  for (const inclusive of [true, false])
    for (const n of [1999, 2000, 2001]) {
      p.duration.inclusive = inclusive
      row.streamDuration = { ...time(n), unit: 'ms' }
      assert.equal(run().state, (inclusive ? n <= 2000 : n < 2000) ? 'ALLOW' : 'BLOCK')
    }
  for (const bad of [null, time(1, 0), { ...time(1), unit: 'unknown' }]) {
    row.streamDuration = bad
    assert.equal(run().state, 'UNRESOLVED')
  }
  row.streamDuration = time(0)
  assert.equal(run().state, 'ALLOW')
})
test('duration basis and rotation select different fields without fallback', () => {
  const { facts, p, run } = input()
  p.duration = { ...time(5, 2), durationBasis: 'PRIMARY_VIDEO', inclusive: true }
  const d = run()
  assert.equal(d.state, 'ALLOW')
  p.duration.durationBasis = 'CONTAINER'
  assert.notEqual(run().profileDigest, d.profileDigest)
  assert.equal(run().state, 'BLOCK')
  facts.video.report.containerDuration = null
  assert.equal(run().state, 'UNRESOLVED')
  delete p.duration
  p.dimensions = { basis: 'DISPLAY', maxWidth: 240, maxHeight: 320 }
  assert.equal(run().state, 'ALLOW')
  p.dimensions.basis = 'ENCODED'
  assert.equal(run().state, 'BLOCK')
})
test('cover identity, bad hashes, attached image and missing coverage', () => {
  const { facts, run } = input()
  facts.cover = cover()
  const original = structuredClone(facts)
  assert.equal(run().state, 'ALLOW')
  assert.deepEqual(facts, original)
  for (const s of ['A'.repeat(64), 'a'.repeat(63), ' ' + 'a'.repeat(64), 'c'.repeat(64)]) {
    facts.video.sha256 = s
    assert.equal(run().state, 'UNRESOLVED')
  }
  facts.video = media()
  ;[facts.video.report, facts.cover.report] = [facts.cover.report, facts.video.report]
  assert.equal(run().state, 'UNRESOLVED')
  facts.cover = cover()
  for (const edit of [
    (r) => (r.mode = 'PROBE'),
    (r) => (r.streamInventory[0].attached = true),
    (r) => (r.checkedStreams = []),
    (r) => (r.inventoryComplete = false),
    (r) => (r.checkedStreams[0].frames = 0),
  ]) {
    facts.video = media()
    edit(facts.video.report)
    assert.equal(run().state, 'UNRESOLVED')
  }
})
test('explicit declaration, disabled scheduling, cover bound and unknown input', () => {
  const { p, fields, facts, run } = input()
  p.declarationRequired = true
  assert.equal(run().state, 'BLOCK')
  fields.declaration = true
  fields.scheduleAt = 120
  assert.equal(run().actions.SCHEDULE, 'BLOCK')
  delete fields.scheduleAt
  facts.cover = media()
  assert.equal(run().state, 'UNRESOLVED')
  facts.cover = cover()
  p.cover.maxWidth = 319
  assert.equal(run().state, 'BLOCK')
  p.cover.maxWidth = 320
  assert.equal(run().state, 'ALLOW')
  p.somethingElse = true
  assert.equal(run().state, 'UNRESOLVED')
})
