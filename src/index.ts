import { createHash } from 'node:crypto'
import { actions } from './types.js'
import type {
  Action,
  Asset,
  Capabilities,
  Decision,
  Evidence,
  Facts,
  Fields,
  Finding,
  Fraction,
  Profile,
  Result,
  Selector,
} from './types.js'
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
const keys = ['platform', 'entry', 'region', 'accountType', 'contentType'] as const
const present = (s: unknown): s is string => typeof s === 'string' && !!s.trim()
const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0
function evidenceError(e: Evidence, selector: Selector, now: number, id?: string, account = false) {
  if (!e || !present(e.revision) || !present(e.source) || !e.scope || !e.supports) return 'MISSING_EVIDENCE'
  if (e.revoked !== undefined && e.revoked !== false) return 'REVOKED'
  if (!validTime(now) || !validTime(e.verifiedAt) || !validTime(e.expiresAt)) return 'TIME_UNKNOWN'
  if (e.verifiedAt > now) return 'NOT_YET_VALID'
  if (now >= e.expiresAt) return 'EXPIRED'
  const scope = e.scope
  if (Object.keys(scope).some((k) => ![...keys, 'stableAccountId'].includes(k))) return 'UNKNOWN_SCOPE'
  if (keys.some((k) => scope[k] !== undefined && scope[k] !== selector[k])) return 'WRONG_SCOPE'
  if (
    account &&
    (!present(id) ||
      scope.stableAccountId !== id ||
      scope.platform !== selector.platform ||
      scope.entry !== selector.entry)
  )
    return 'WRONG_ACCOUNT'
  if (scope.stableAccountId !== undefined && scope.stableAccountId !== id) return 'WRONG_ACCOUNT'
  return null
}

export function createRegistry(profiles: readonly Profile[]) {
  const snapshots = freeze(structuredClone(profiles))
  return {
    resolve(selector: Selector, asOf: number, revision?: string) {
      const matches = snapshots.filter(
        (p) =>
          keys.every((k) => present(selector[k]) && p.selector[k] === selector[k]) &&
          (revision === undefined || revision === p.revision)
      )
      if (matches.length !== 1)
        return { ok: false, reason: matches.length ? 'AMBIGUOUS' : 'NO_MATCH' } as const
      const profile = matches[0]!
      if (profile.schema !== 'Profile/v1' || !present(profile.revision))
        return { ok: false, reason: 'BAD_VERSION' } as const
      const error = evidenceError(profile.rules, profile.selector, asOf)
      return error ? ({ ok: false, reason: error } as const) : ({ ok: true, profile } as const)
    },
  }
}

function seconds(f: Fraction | null | undefined) {
  if (
    !f ||
    !['s', 'ms'].includes(f.unit) ||
    typeof f.numerator !== 'string' ||
    typeof f.denominator !== 'string' ||
    !/^\d{1,64}$/.test(f.numerator) ||
    !/^[1-9]\d{0,63}$/.test(f.denominator)
  )
    return null
  return { n: BigInt(f.numerator), d: BigInt(f.denominator) * (f.unit === 'ms' ? 1000n : 1n) }
}
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const sha = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const combine = (states: Result[]): Result =>
  states.includes('BLOCK')
    ? 'BLOCK'
    : states.includes('UNRESOLVED') || !states.length
      ? 'UNRESOLVED'
      : 'ALLOW'

/** Evaluate only the requested operations. UTC instants are integer milliseconds. */
export function evaluate(
  p: Profile,
  facts: Facts,
  fields: Fields,
  cap: Capabilities,
  asOf: number
): Decision {
  const issues: Finding[] = [],
    measurements: Decision['measurements'] = []
  const unknown = (path: string, code: string) =>
    issues.push({ path, code, state: 'UNRESOLVED', hint: '请核实或补齐依据' })
  const block = (path: string, code: string, hint: string) =>
    issues.push({ path, code, state: 'BLOCK', hint })
  const required = new Set(cap.requested)
  if (!validTime(asOf)) unknown('asOf', 'TIME_UNKNOWN')
  if (cap.requireQuery) required.add('QUERY')
  const writes = [...required].some((a) => a !== 'QUERY')
  if (writes && facts.cover) required.add('COVER')
  if (writes && fields.visibility !== undefined) required.add('VISIBILITY')
  if (writes && fields.scheduleAt !== undefined) required.add('SCHEDULE')
  if (!required.size || [...required].some((a) => !actions.includes(a)))
    unknown('requested', 'INVALID_ACTION')
  if (!present(cap.stableAccountId)) unknown('stableAccountId', 'MISSING_SUBJECT')
  if (p.schema !== 'Profile/v1' || !present(p.revision) || keys.some((k) => !present(p.selector[k])))
    unknown('profile', 'BAD_PROFILE')
  if (
    Object.keys(p).some(
      (k) =>
        ![
          'schema',
          'revision',
          'selector',
          'rules',
          'title',
          'duration',
          'cover',
          'dimensions',
          'declarationRequired',
        ].includes(k)
    )
  )
    unknown('profile', 'UNKNOWN_RULE')
  const sources = [
    ['rules', p.rules],
    ['adapter', cap.adapter],
    ['account', cap.account],
  ] as const
  const errors = sources.map(([name, e]) =>
    evidenceError(e, p.selector, asOf, cap.stableAccountId, name === 'account')
  )
  const window = errors.some(Boolean)
    ? null
    : {
        startsAt: Math.max(...sources.map(([, e]) => e.verifiedAt)),
        expiresAt: Math.min(...sources.map(([, e]) => e.expiresAt)),
      }
  const common = issues.map((i) => i.state)
  function measure(
    path: string,
    actual: unknown,
    limit: unknown,
    unit: string,
    exceeded: boolean,
    basis?: string
  ) {
    measurements.push({ path, actual, limit, unit, ...(basis ? { basis } : {}) })
    if (exceeded)
      issues.push({
        state: 'BLOCK',
        path,
        code: 'LIMIT',
        actual,
        limit,
        unit,
        hint: '请调整该字段后重新预检',
      })
  }
  function media(asset: Asset | undefined, name: 'video' | 'cover') {
    const r = asset?.report
    if (
      !r ||
      !asset ||
      !sha(asset.sha256) ||
      r.inputSha256 !== asset.sha256 ||
      !positive(asset.byteLength) ||
      asset.byteLength !== r.byteLength ||
      !sha(r.configDigest) ||
      !sha(r.toolchainDigest) ||
      r.schema !== 'Inspection/v1'
    ) {
      unknown(name, 'ASSET_MISMATCH')
      return
    }
    if (r.status === 'INVALID') {
      block(name, 'DAMAGED', '请更换损坏的素材')
      return
    }
    const inv = r.streamInventory,
      checked = r.checkedStreams
    if (
      !r.inventoryComplete ||
      r.status !== 'COMPLETE' ||
      r.mode !== 'FULL' ||
      !Array.isArray(inv) ||
      !Array.isArray(checked) ||
      inv.length !== checked.length ||
      new Set(inv.map((s) => s.index)).size !== inv.length ||
      inv.some(
        (s) =>
          !Number.isSafeInteger(s.index) ||
          s.index < 0 ||
          !['video', 'audio'].includes(s.kind) ||
          s.attached ||
          !checked.some(
            (c) =>
              c.index === s.index &&
              c.mode === 'FULL' &&
              c.status === 'COMPLETE' &&
              c.reason === 'EOF' &&
              c.exitCode === 0 &&
              positive(c.frames)
          )
      )
    ) {
      unknown(name, 'INSUFFICIENT_COVERAGE')
      return
    }
    const selected = inv.find((s) => s.index === asset.primary && s.kind === 'video' && !s.attached)
    if (!selected) {
      unknown(name + '.primary', 'MISSING_PRIMARY')
      return
    }
    if (inv.filter((s) => s.kind === 'video').length !== 1) unknown(name, 'EXTRA_VIDEO')
    const image = ['png_pipe', 'jpeg_pipe', 'webp_pipe'].includes(r.format ?? '')
    if (
      !r.format ||
      (name === 'video' && image) ||
      (name === 'cover' && (!image || inv.length !== 1 || checked[0]?.frames !== 1))
    )
      unknown(name, 'UNEXPECTED_MEDIA')
    const limits = name === 'cover' ? p.cover : p.dimensions
    if (limits) {
      const basis = name === 'cover' ? 'ENCODED' : p.dimensions?.basis
      for (const k of ['width', 'height'] as const) {
        const limit = k === 'width' ? limits.maxWidth : limits.maxHeight
        const value =
          basis === 'ENCODED'
            ? selected[k]
            : basis === 'DISPLAY'
              ? k === 'width'
                ? selected.displayWidth
                : selected.displayHeight
              : null
        const path = name + '.streamInventory[' + asset.primary + '].' + k
        if (!positive(value) || !positive(limit)) unknown(path, 'DIMENSION_UNKNOWN')
        else measure(path, value, limit, 'px', value > limit, basis)
      }
    }
    const rule = p.duration
    if (name === 'video' && rule) {
      const basis = rule.durationBasis
      const isStream = basis === 'PRIMARY_VIDEO'
      const value = isStream ? selected.streamDuration : basis === 'CONTAINER' ? r.containerDuration : null
      const path = isStream
        ? 'video.streamInventory[' + asset.primary + '].streamDuration'
        : 'video.containerDuration'
      const a = seconds(value),
        b = seconds(rule)
      if (!a || !b || typeof rule.inclusive !== 'boolean') unknown(path, 'DURATION_UNKNOWN')
      else
        measure(
          path,
          value,
          rule,
          rule.unit,
          rule.inclusive ? a.n * b.d > b.n * a.d : a.n * b.d >= b.n * a.d,
          basis
        )
    }
  }
  if (writes) {
    media(facts.video, 'video')
    if (required.has('COVER')) media(facts.cover, 'cover')
    if (p.title) {
      const { unit, max, inclusive, required: mandatory } = p.title
      const title = fields.title
      if (
        typeof mandatory !== 'boolean' ||
        typeof inclusive !== 'boolean' ||
        !Number.isSafeInteger(max) ||
        max < 0 ||
        !['UTF8_BYTES', 'CODE_POINTS'].includes(unit)
      )
        unknown('title', 'UNKNOWN_METRIC')
      else if (title === undefined) {
        if (mandatory) block('title', 'MISSING', '请填写标题')
      } else if (typeof title !== 'string') unknown('title', 'BAD_VALUE')
      else if (mandatory && !title.length) block('title', 'EMPTY', '请填写标题')
      else {
        const count = unit === 'CODE_POINTS' ? [...title].length : Buffer.byteLength(title)
        measure('title', count, max, unit, inclusive ? count > max : count >= max)
      }
    }
    if (p.declarationRequired && fields.declaration !== true)
      block('declaration', 'REQUIRED', '请完成必要声明')
    if (required.has('VISIBILITY') && !present(fields.visibility))
      block('visibility', 'MISSING', '请选择可见范围')
    if (
      required.has('SCHEDULE') &&
      (!Number.isSafeInteger(fields.scheduleAt) || (fields.scheduleAt ?? 0) <= asOf)
    )
      block('scheduleAt', 'INVALID_TIME', '请选择未来的时间')
  }
  const result: Partial<Record<Action, Result>> = {}
  const writing = issues.map((i) => i.state)
  for (const action of actions.filter((a) => required.has(a))) {
    const states: Result[] = ['ALLOW', ...(action === 'QUERY' ? common : writing)]
    sources.forEach(([name, e], idx) => {
      const reason = errors[idx],
        path = name + '.' + action
      if (reason || !['UNSUPPORTED', 'SUPPORTED'].includes(e.supports[action] ?? 'UNKNOWN')) {
        unknown(path, reason ?? 'NO_EVIDENCE')
        states.push('UNRESOLVED')
      } else if (e.supports[action] === 'UNSUPPORTED') {
        block(path, 'UNSUPPORTED', '该动作不受支持')
        states.push('BLOCK')
      }
    })
    result[action] = combine(states)
  }
  return {
    schema: 'Decision/v1',
    asOf,
    profileDigest: digest(p),
    inputDigest: digest({ facts, fields }),
    capabilityDigest: digest(cap),
    state: combine([...issues.map((i) => i.state), ...Object.values(result)]),
    actions: result,
    window,
    issues,
    measurements,
  }
}
