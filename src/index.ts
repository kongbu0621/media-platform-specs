import { digest, snapshot } from './snapshot.js'
import { actions } from './types.js'
import type {
  Action,
  Capabilities,
  Decision,
  Evidence,
  EvidenceSummary,
  Facts,
  Fields,
  Finding,
  Profile,
  Result,
  Selector,
} from './types.js'
import {
  type Limits,
  evidenceError,
  keys,
  only,
  present,
  profileError,
  record,
  ruleErrors,
  selectorValid,
  validTime,
} from './contracts.js'
import { conflictingAssets, media, type Reporter } from './media.js'
export { digest } from './snapshot.js'
export * from './types.js'
export { exampleProfiles, exampleCapabilities } from './samples.js'

export function createRegistry(profiles: readonly Profile[]) {
  const snapshots: readonly Profile[] = snapshot(Array.isArray(profiles) ? profiles : [])
  return {
    resolve(selector: Selector, asOf: number, revision?: string) {
      const choice = record(selector) ? snapshot(selector) : selector
      if (!selectorValid(choice)) return { ok: false, reason: 'NO_MATCH' } as const
      const matches = snapshots.filter(
        (p) =>
          record(p) &&
          record(p.selector) &&
          keys.every((k) => p.selector[k] === choice[k]) &&
          (revision === undefined || revision === p.revision)
      )
      if (matches.length !== 1)
        return { ok: false, reason: matches.length ? 'AMBIGUOUS' : 'NO_MATCH' } as const
      const profile = matches[0]!
      const error =
        profileError(profile) ??
        ruleErrors(profile, true)[0]?.[1] ??
        evidenceError(profile.rules, profile.selector, asOf)
      return error ? ({ ok: false, reason: error } as const) : ({ ok: true, profile } as const)
    },
  }
}

const combine = (states: Result[]): Result =>
  states.includes('BLOCK')
    ? 'BLOCK'
    : states.includes('UNRESOLVED') || !states.length
      ? 'UNRESOLVED'
      : 'ALLOW'

function checkFields(fields: Fields, p: Limits, { block, unknown, measure }: Reporter) {
  if (!record(fields)) {
    unknown('fields', 'BAD_VALUE')
    return
  }
  if (!only(fields, ['title', 'description', 'tags', 'declaration', 'visibility', 'scheduleAt']))
    unknown('fields', 'UNKNOWN_FIELD')
  if (fields.description !== undefined && typeof fields.description !== 'string')
    unknown('description', 'BAD_VALUE')
  if (
    fields.tags !== undefined &&
    (!Array.isArray(fields.tags) || fields.tags.some((t) => typeof t !== 'string'))
  )
    unknown('tags', 'BAD_VALUE')
  const { title } = fields
  if (title !== undefined && typeof title !== 'string') unknown('title', 'BAD_VALUE')
  else if (p.title) {
    const { unit, max, inclusive, required: mandatory } = p.title
    if (title === undefined) {
      if (mandatory) block('title', 'MISSING', '请填写标题')
    } else if (mandatory && !title.length) block('title', 'EMPTY', '请填写标题')
    else {
      const count = unit === 'CODE_POINTS' ? [...title].length : Buffer.byteLength(title)
      measure({ path: 'title', actual: count, limit: max, unit }, inclusive ? count > max : count >= max)
    }
  }
  if (fields.declaration !== undefined && typeof fields.declaration !== 'boolean')
    unknown('declaration', 'BAD_VALUE')
  else if (p.declarationRequired === true && fields.declaration !== true)
    block('declaration', 'REQUIRED', '请完成必要声明')
}

/** Evaluate only the requested operations. UTC instants are integer milliseconds. */
export function evaluate(
  p: Profile,
  facts: Facts,
  fields: Fields,
  cap: Capabilities,
  asOf: number
): Decision {
  const profileDigest = digest(p),
    inputDigest = digest({ facts, fields }),
    capabilityDigest = digest(cap)
  const issues: Finding[] = [],
    measurements: Decision['measurements'] = []
  function report(scope: Finding['scope']): Reporter {
    return {
      unknown: (path, code) =>
        issues.push({ scope, path, code, state: 'UNRESOLVED', hint: '请核实或补齐依据' }),
      block: (path, code, hint) => issues.push({ scope, path, code, state: 'BLOCK', hint }),
      measure(m, exceeded) {
        measurements.push(m)
        if (exceeded)
          issues.push({ scope, ...m, state: 'BLOCK', code: 'LIMIT', hint: '请调整该字段后重新预检' })
      },
    }
  }
  const { unknown } = report('ALL')
  if (!validTime(asOf)) unknown('asOf', 'TIME_UNKNOWN')
  if (!only(cap, ['stableAccountId', 'requested', 'requireQuery', 'account', 'adapter']))
    unknown('capabilities', 'BAD_CAPABILITIES')
  if (!present(cap?.stableAccountId)) unknown('stableAccountId', 'MISSING_SUBJECT')
  const error = profileError(p)
  if (error) unknown('profile', error)
  const list = Array.isArray(cap?.requested) ? cap.requested : []
  const required = new Set<Action>(list.filter((a) => actions.includes(a)))
  if (!list.length || required.size !== list.length) unknown('requested', 'INVALID_ACTION')
  if (cap?.requireQuery === true) required.add('QUERY')
  else if (cap?.requireQuery !== undefined && cap.requireQuery !== false) unknown('requireQuery', 'BAD_VALUE')

  const writes = [...required].some((a) => a !== 'QUERY')
  if (writes && facts?.cover !== undefined) required.add('COVER')
  if (writes && fields?.visibility !== undefined) required.add('VISIBILITY')
  if (writes && fields?.scheduleAt !== undefined) required.add('SCHEDULE')

  function summarize(e: Evidence, role: keyof Decision['evidence']): EvidenceSummary {
    const reason =
      (role === 'rules' ? error : null) ??
      evidenceError(e, p?.selector, asOf, cap?.stableAccountId, role === 'account')
    const supports: EvidenceSummary['supports'] = {}
    for (const action of required) {
      const value = reason ? undefined : e.supports[action]
      supports[action] = value === 'SUPPORTED' || value === 'UNSUPPORTED' ? value : 'UNKNOWN'
    }
    return { digest: record(e) ? digest(e) : null, reason, supports }
  }
  const evidence = {
    rules: summarize(p?.rules, 'rules'),
    adapter: summarize(cap?.adapter, 'adapter'),
    account: summarize(cap?.account, 'account'),
  }
  const roles = ['rules', 'adapter', 'account'] as const
  const sources = [p?.rules, cap?.adapter, cap?.account]
  let window = roles.some((role) => evidence[role].reason !== null)
    ? null
    : {
        startsAt: Math.max(...sources.map((e) => e.verifiedAt)),
        expiresAt: Math.min(...sources.map((e) => e.expiresAt)),
      }

  if (writes) {
    const shared = report('WRITES')
    const cover = report('COVER')
    if (!only(facts, ['video', 'cover'])) shared.unknown('facts', 'BAD_VALUE')
    const conflict = conflictingAssets(facts)
    if (conflict) shared.unknown('cover.sha256', 'CONFLICTING_ASSETS')
    // Invalidated platform evidence cannot impose its old limits. Independent
    // facts (e.g. a damaged video) and valid prohibitions still count.
    const rules: Limits = evidence.rules.reason ? {} : { ...p }
    if (!evidence.rules.reason) {
      for (const [key, code] of ruleErrors(p, required.has('COVER'))) {
        const destination = key === 'cover' ? cover : shared
        destination.unknown(key, code)
        delete rules[key]
      }
    }
    const mediaRules = conflict ? {} : rules
    media(facts?.video, 'video', mediaRules, shared)
    if (required.has('COVER')) media(facts?.cover, 'cover', mediaRules, cover)
    checkFields(fields, rules, shared)
    if (required.has('VISIBILITY') && !present(fields?.visibility))
      report('VISIBILITY').block('visibility', 'MISSING', '请选择可见范围')
    if (required.has('SCHEDULE')) {
      const at = fields?.scheduleAt
      if (at === undefined || !validTime(at) || (validTime(asOf) && at <= asOf)) {
        report('SCHEDULE').block('scheduleAt', 'INVALID_TIME', '请选择未来的时间')
        window = null
      } else if (window) window.expiresAt = Math.min(window.expiresAt, at)
    }
  }

  const result: Decision['actions'] = {}
  for (const action of actions.filter((a) => required.has(a))) {
    const { unknown, block } = report(action)
    for (const role of roles) {
      const { supports, reason } = evidence[role]
      const path = role + '.' + action
      if (supports[action] === 'UNSUPPORTED') {
        block(path, 'UNSUPPORTED', '该动作不受支持')
      } else if (supports[action] !== 'SUPPORTED') {
        unknown(path, reason ?? 'NO_EVIDENCE')
      }
    }
    const applicable = issues.filter(
      ({ scope }) => scope === 'ALL' || scope === action || (scope === 'WRITES' && action !== 'QUERY')
    )
    result[action] = combine(['ALLOW', ...applicable.map((i) => i.state)])
  }
  return {
    schema: 'Decision/v1',
    asOf: validTime(asOf) ? asOf : null,
    profileDigest,
    inputDigest,
    capabilityDigest,
    state: combine([...issues.map((i) => i.state), ...Object.values(result)]),
    actions: result,
    window,
    evidence,
    issues,
    measurements,
  }
}
