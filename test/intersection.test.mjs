import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actions } from '../dist/index.js'
import { input, cover } from './fixtures.mjs'

const statuses = ['SUPPORTED', 'UNKNOWN', 'UNSUPPORTED']
const invalidations = [
  (e) => (e.expiresAt = 50),
  (e) => (e.revoked = true),
  (e) => (e.scope.stableAccountId = 'another-account'),
]

for (const action of actions)
  test(action + ' checks 27 intersections, each with 9 invalidations and a control', () => {
    const counts = { ALLOW: 0, BLOCK: 0, UNRESOLVED: 0 }
    for (const a of statuses)
      for (const b of statuses)
        for (const c of statuses) {
          for (let sample = -1; sample < 9; sample++) {
            const { p, cap, facts, fields, run } = input()
            cap.requested = [action]
            if (action === 'COVER') facts.cover = cover()
            if (action === 'SCHEDULE') fields.scheduleAt = 80
            if (action === 'VISIBILITY') fields.visibility = 'PRIVATE'
            const sources = [p.rules, cap.adapter, cap.account],
              values = [a, b, c]
            sources.forEach((e, i) => (e.supports[action] = values[i]))
            if (sample >= 0) {
              const role = Math.floor(sample / 3)
              invalidations[sample % 3](sources[role])
              values[role] = 'UNKNOWN'
            }
            const expected = values.includes('UNSUPPORTED')
              ? 'BLOCK'
              : values.includes('UNKNOWN')
                ? 'UNRESOLVED'
                : 'ALLOW'
            const d = run()
            assert.equal(d.state, expected, JSON.stringify({ action, a, b, c, sample }))
            assert.deepEqual(d.actions, { [action]: expected })
            if (sample < 0) counts[d.state]++
            else assert.equal(d.window, null)
          }
        }
    assert.deepEqual(counts, { ALLOW: 1, BLOCK: 19, UNRESOLVED: 7 })
  })
