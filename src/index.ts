export { pilotFacts, type PilotPlatform, type PilotAction, type PilotEvidence } from './pilot.js'
import { evidenceContract, validateEvidence } from '@kongbu0621/media-quality-core/evidence'
import { digest, snapshot } from './snapshot.js'
import { actions } from './types.js'
import type {
  Action,
  Asset,
  Capabilities,
  Decision,
  Evidence,
  EvidenceSummary,
  Facts,
  Fields,
  Finding,
  Profile,
  ResolvedProfile,
  Result,
  Selector,
} from './types.js'
import {
  type Limits,
  boundAccount,
  sourceError,
  supportMapError,
  validSupport,
  keys,
  only,
  present,
  identifier,
  profileError,
  profileIdentityError,
  record,
  parseLimits,
  selectorValid,
  validTime,
} from './contracts.js'
import { conflictingAssets, media, type Reporter } from './media.js'
export { digest } from './snapshot.js'
export * from './types.js'
export { exampleProfiles, exampleCapabilities } from './samples.js'

export function createRegistry(profiles: readonly Profile[]) {
  const snapshots: readonly ResolvedProfile[] = snapshot(Array.isArray(profiles) ? profiles : [])
  return {
    resolve(selector: Selector, asOf: number, revision?: string, stableAccountId?: string) {
      if (!record(selector)) return { ok: false, reason: 'NO_MATCH' } as const
      const query = snapshot({
        selector,
        ...(revision !== undefined ? { revision } : {}),
        ...(stableAccountId !== undefined ? { stableAccountId } : {}),
      })
      const { selector: choice, revision: wanted, stableAccountId: subject } = query
      if (!selectorValid(choice)) return { ok: false, reason: 'NO_MATCH' } as const
      if (subject !== undefined && !identifier(subject)) return { ok: false, reason: 'WRONG_ACCOUNT' } as const
      const matches = snapshots.filter(
        (p) =>
          record(p) &&
          record(p.selector) &&
          keys.every((k) => p.selector[k] === choice[k]) &&
          (wanted === undefined || wanted === p.revision)
      )
      if (!matches.length) return { ok: false, reason: 'NO_MATCH' } as const
      // Only an explicit, disjoint binding can eliminate a candidate.
      // Evidence dates cannot choose or roll back a revision.
      const applicable = matches.filter((p) => {
        const bound = boundAccount(p)
        return subject === undefined || bound === undefined || bound === subject
      })
      if (applicable.length !== 1)
        return { ok: false, reason: applicable.length ? 'AMBIGUOUS' : 'WRONG_ACCOUNT' } as const
      const profile = applicable[0]!
      const error =
        profileError(profile) ??
        parseLimits(profile, true).errors[0]?.[1] ??
        sourceError(profile.rules, profile.selector, asOf, subject) ??
        supportMapError(profile.rules.supports)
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
  else if (title === undefined) {
    if (p.titleRequired) block('title', 'MISSING', '请填写标题')
  } else if (p.titleRequired && !title.length) block('title', 'EMPTY', '请填写标题')
  else if (p.title) {
    const { unit, max, inclusive } = p.title
    const count = unit === 'CODE_POINTS' ? [...title].length : Buffer.byteLength(title)
    measure({ path: 'title', actual: count, limit: max, unit }, inclusive ? count > max : count >= max)
  }
  if (fields.declaration !== undefined && typeof fields.declaration !== 'boolean')
    unknown('declaration', 'BAD_VALUE')
  else if (p.declarationRequired === true && fields.declaration !== true)
    block('declaration', 'REQUIRED', '请完成必要声明')
}

// Quality checks both the caller's selection and the report. Only fields
// from the report itself live below the asset's report key.
function evidencePath(name: string, asset: Asset, path: string) {
  if (path === 'primary') return name + '.primary'
  if (path === 'expected.sha256' || path === 'expected.byteLength') return name + path.slice('expected'.length)
  if (path === 'expected') {
    const missing = ['primary', 'sha256', 'byteLength'].find(key => !Object.hasOwn(asset, key))
    return missing ? name + '.' + missing : name
  }
  return name + '.report' + (path && path !== 'report' ? '.' + path : '')
}

// Partial Inspection/v1 projections remain usable for local previews and
// replay of the exact decision made under the earlier rules. They never
// establish that a current inspection has been completed.
function verifiedMedia(asset: Asset | undefined, name: 'video' | 'cover', rules: Limits, reporter: Reporter) {
  if (!asset) return media(asset, name, rules, reporter)
  if (!only(asset, ['sha256', 'byteLength', 'primary', 'report']))
    return reporter.unknown(name, 'UNKNOWN_FIELD')
  if (evidenceContract !== 'MediaEvidence/v1') return reporter.unknown(name, 'UNSUPPORTED_EVIDENCE')
  const result = validateEvidence(asset.report, {
    role: name === 'video' ? 'VIDEO' : 'COVER',
    primary: asset.primary,
    expected: { sha256: asset.sha256, byteLength: asset.byteLength },
  })
  if (result.state === 'ALLOW') return media(asset, name, rules, reporter)
  // Untrusted measurements cannot establish even a limit violation.
  if (!result.issues.length) return reporter.unknown(name, 'UNVERIFIED_MEDIA')
  for (const issue of result.issues) {
    const path = evidencePath(name, asset, issue.path)
    if ((issue.state ?? result.state) === 'BLOCK') reporter.block(path, issue.code, '请重新检查素材')
    else reporter.unknown(path, issue.code)
  }
}

/** Local projection and historical replay only. Use evaluateVerified for delivery. */
export function evaluate(
  p: Profile,
  facts: Facts,
  fields: Fields,
  cap: Capabilities,
  asOf: number
): Decision {
  return decide(p, facts, fields, cap, asOf, false)
}

/** Check current media evidence before applying platform limits. No I/O. */
export function evaluateVerified(
  p: Profile, facts: Facts, fields: Fields, cap: Capabilities, asOf: number
): Decision {
  return decide(p, facts, fields, cap, asOf, true)
}

function decide(
  p: Profile, facts: Facts, fields: Fields, cap: Capabilities, asOf: number, verified: boolean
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
  const check = verified ? identifier : present
  if (!check(cap?.stableAccountId)) unknown('stableAccountId', 'MISSING_SUBJECT')
  const error = profileError(p, check)
  if (error) unknown('profile', error)
  const list = Array.isArray(cap?.requested) ? cap.requested : []
  const required = new Set<Action>(list.filter((a) => actions.includes(a)))
  if (!list.length || required.size !== list.length) unknown('requested', 'INVALID_ACTION')
  if (cap?.requireQuery === true) {
    if (required.size) required.add('QUERY')
  } else if (cap?.requireQuery !== undefined && cap.requireQuery !== false)
    unknown('requireQuery', 'BAD_VALUE')

  const writes = [...required].some((a) => a !== 'QUERY')
  if (writes && facts?.cover !== undefined) required.add('COVER')
  if (writes && fields?.visibility !== undefined) required.add('VISIBILITY')
  if (writes && fields?.scheduleAt !== undefined) required.add('SCHEDULE')

  const roles = ['rules', 'adapter', 'account'] as const
  const sources = { rules: p?.rules, adapter: cap?.adapter, account: cap?.account }
  const checkSource = (role: (typeof roles)[number]) =>
    sourceError(sources[role], p?.selector, asOf, cap?.stableAccountId, role === 'account', check)
  const ruleError = profileIdentityError(p, check) ?? checkSource('rules')
  function summarize(e: Evidence, error: string | null): EvidenceSummary {
    return {
      digest: record(e) ? digest(e) : null,
      reason: error ?? (record(e.supports) ? null : 'MISSING_EVIDENCE'),
      supports: {},
    }
  }
  const evidence = {
    rules: summarize(sources.rules, ruleError),
    adapter: summarize(sources.adapter, checkSource('adapter')),
    account: summarize(sources.account, checkSource('account')),
  }
  let window =
    !required.size || roles.some((role) => evidence[role].reason !== null)
      ? null
      : {
          startsAt: Math.max(...roles.map((role) => sources[role].verifiedAt)),
          expiresAt: Math.min(...roles.map((role) => sources[role].expiresAt)),
        }

  if (writes) {
    const shared = report('WRITES')
    const inspect = verified ? verifiedMedia : media
    // Keep historical projections and an independent query readable.
    // A new write cannot interpret an undeclared action as an extension.
    if (verified) {
      for (const role of roles) {
        const table = sources[role]?.supports
        if (record(table) && !only(table, actions)) shared.unknown(role + '.supports', 'UNKNOWN_FIELD')
      }
    }
    const cover = report('COVER')
    if (!only(facts, ['video', 'cover'])) shared.unknown('facts', 'BAD_VALUE')
    const conflict = conflictingAssets(facts)
    if (conflict) shared.unknown('cover.sha256', 'CONFLICTING_ASSETS')
    // Invalidated platform evidence cannot impose its old limits. Independent
    // facts (e.g. a damaged video) and valid prohibitions still count.
    const { limits: rules, errors } = ruleError
      ? { limits: {}, errors: [] }
      : parseLimits(p, required.has('COVER'))
    for (const [key, code] of errors) {
      const destination = key === 'cover' ? cover : shared
      destination.unknown(key, code)
    }
    const mediaRules = conflict ? {} : rules
    inspect(facts?.video, 'video', mediaRules, shared)
    if (required.has('COVER')) inspect(facts?.cover, 'cover', mediaRules, cover)
    checkFields(fields, rules, shared)
    if (required.has('VISIBILITY')) {
      if (!present(fields?.visibility)) report('VISIBILITY').block('visibility', 'MISSING', '请选择可见范围')
      else if (!check(fields.visibility)) report('VISIBILITY').unknown('visibility', 'BAD_VALUE')
    }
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
      const value = reason ? undefined : sources[role].supports[action]
      const valid = validSupport(value)
      supports[action] = valid ? value : 'UNKNOWN'
      const path = role + '.' + action
      if (supports[action] === 'UNSUPPORTED') {
        block(path, 'UNSUPPORTED', '该动作不受支持')
      } else if (supports[action] !== 'SUPPORTED') {
        unknown(path, reason ?? (value !== undefined && !valid ? 'INVALID_SUPPORT' : 'NO_EVIDENCE'))
      }
    }
    const applicable = issues.filter(
      ({ scope }) => scope === 'ALL' || scope === action || (scope === 'WRITES' && action !== 'QUERY')
    )
    result[action] = combine(['ALLOW', ...applicable.map((i) => i.state)])
  }
  const decision: Decision = {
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
  // Decision/v1 is a JSON value. Return the same independent occurrences
  // of fractions and the same zero representation as a replay. Only the
  // bounded decision is copied, never the full inspection or source records.
  return JSON.parse(JSON.stringify(decision)) as Decision
}
