import { createHash } from 'node:crypto'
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
import { media, type Reporter } from './media.js'
export * from './types.js'
export { exampleProfiles, exampleCapabilities } from './samples.js'

function canonical(x: unknown): string {
  if (typeof x === 'string' && !x.isWellFormed()) throw TypeError('INVALID_UNICODE')
  if (typeof x === 'number' && !Number.isSafeInteger(x)) throw TypeError('UNSAFE_NUMBER')
  if (Array.isArray(x)) return '[' + Array.from(x, canonical).join(',') + ']'
  if (x && typeof x === 'object') {
    if (Object.getPrototypeOf(x) !== Object.prototype) throw TypeError('JSON_OBJECT_REQUIRED')
    const obj = x as Record<string, unknown>
    return (
      '{' +
      Object.keys(obj)
        .sort()
        .map((k) => canonical(k) + ':' + canonical(obj[k]))
        .join(',') +
      '}'
    )
  }
  if (x === null || ['boolean', 'string', 'number'].includes(typeof x)) return JSON.stringify(x)
  throw TypeError('NON_JSON_VALUE')
}
export const digest = (x: unknown) => createHash('sha256').update(canonical(x)).digest('hex')
function freeze<T>(value: T): Readonly<T> {
  if (value && typeof value === 'object') for (const v of Object.values(value)) freeze(v)
  return Object.freeze(value)
}

export function createRegistry(profiles: readonly Profile[]) {
  const snapshots: readonly Profile[] = freeze(structuredClone(Array.isArray(profiles) ? profiles : []))
  return {
    resolve(selector: Selector, asOf: number, revision?: string) {
      if (!selectorValid(selector))
        return { ok: false, reason: 'NO_MATCH' } as const
      const matches = snapshots.filter(
        (p) =>
          record(p) &&
          record(p.selector) &&
          keys.every((k) => p.selector[k] === selector[k]) &&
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

function checkFields(
  fields: Fields,
  p: Limits,
  required: ReadonlySet<Action>,
  { block, unknown, measure }: Reporter
) {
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
  if (required.has('VISIBILITY') && !present(fields.visibility))
    block('visibility', 'MISSING', '请选择可见范围')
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
  const report: Reporter = {
    unknown: (path, code) => issues.push({ path, code, state: 'UNRESOLVED', hint: '请核实或补齐依据' }),
    block: (path, code, hint) => issues.push({ path, code, state: 'BLOCK', hint }),
    measure(m, exceeded) {
      measurements.push(m)
      if (exceeded) issues.push({ ...m, state: 'BLOCK', code: 'LIMIT', hint: '请调整该字段后重新预检' })
    },
  }
  const { unknown, block } = report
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

  const common = issues.map((i) => i.state)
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
    if (!only(facts, ['video', 'cover'])) unknown('facts', 'BAD_VALUE')
    // Invalidated platform evidence cannot impose its old limits. Independent
    // facts (e.g. a damaged video) and valid prohibitions still count.
    const rules: Limits = evidence.rules.reason ? {} : { ...p }
    if (!evidence.rules.reason) {
      for (const [key, code] of ruleErrors(p, required.has('COVER'))) {
        unknown(key, code)
        delete rules[key]
      }
    }
    media(facts?.video, 'video', rules, report)
    if (required.has('COVER')) media(facts?.cover, 'cover', rules, report)
    checkFields(fields, rules, required, report)
    if (required.has('SCHEDULE')) {
      const at = fields?.scheduleAt
      if (at === undefined || !validTime(at) || (validTime(asOf) && at <= asOf)) {
        block('scheduleAt', 'INVALID_TIME', '请选择未来的时间')
        window = null
      } else if (window) window.expiresAt = Math.min(window.expiresAt, at)
    }
  }

  const result: Decision['actions'] = {}
  const writing = issues.map((i) => i.state)
  for (const action of actions.filter((a) => required.has(a))) {
    const states: Result[] = ['ALLOW', ...(action === 'QUERY' ? common : writing)]
    for (const role of roles) {
      const { supports, reason } = evidence[role]
      const path = role + '.' + action
      if (supports[action] === 'UNSUPPORTED') {
        block(path, 'UNSUPPORTED', '该动作不受支持')
        states.push('BLOCK')
      } else if (supports[action] !== 'SUPPORTED') {
        unknown(path, reason ?? 'NO_EVIDENCE')
        states.push('UNRESOLVED')
      }
    }
    result[action] = combine(states)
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
