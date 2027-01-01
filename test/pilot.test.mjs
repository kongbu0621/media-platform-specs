import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pilotFacts } from '../dist/index.js'

test('publication documentation does not grant an account or establish lookup', () => {
  const douyin = pilotFacts('douyin')
  assert.equal(douyin.checkedOn, '2027-01-02')
  assert.equal(pilotFacts('wechat-channels').checkedOn, '2026-12-30')
  assert.equal(douyin.api.upload, 'DOCUMENTED')
  assert.equal(douyin.api.create, 'DOCUMENTED')
  assert.equal(douyin.api.remoteDraft, 'UNVERIFIED')
  assert.equal(douyin.api.lookup, 'UNVERIFIED')
  for (const id of ['douyin', 'wechat-channels']) {
    const facts = pilotFacts(id)
    assert.equal(facts.mode, 'LOCAL_ONLY')
    assert.equal(facts.account, 'UNVERIFIED')
    assert.equal('supports' in facts, false)
    assert.equal(new URL(facts.portal).protocol, 'https:')
  }
})

test('unconfirmed Channels publishing stays unknown even after another caller edits its copy', () => {
  pilotFacts('wechat-channels').api.create = 'DOCUMENTED'
  assert.ok(Object.values(pilotFacts('wechat-channels').api).every(x => x === 'UNVERIFIED'))
  for (const id of ['alpha', 'wechat', '__proto__', null, {}])
    assert.throws(() => pilotFacts(id), /未知辅助平台/)
})
