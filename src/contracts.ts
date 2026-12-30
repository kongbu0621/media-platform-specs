import { actions, type Evidence, type Fraction, type Profile, type Selector, type Support } from './types.js'

export const record = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v)
export const only = (v: object, keys: readonly string[]) =>
  record(v) && Object.keys(v).every((k) => keys.includes(k))
export const present = (s: unknown): s is string => typeof s === 'string' && s.trim() !== '' && s === s.trim()
// Formal identifiers must survive exact storage and comparison.
// Historical projections still use the original presence check.
export const identifier = (s: unknown): s is string => present(s) && !s.includes('\0')
export const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0
export const keys = ['platform', 'entry', 'region', 'accountType', 'contentType'] as const
export const selectorValid = (s: Selector, check = identifier) =>
  only(s, keys) && keys.every((k) => k === 'platform' || k === 'entry' ? check(s[k]) : present(s[k]))

export function seconds(f: Fraction | null | undefined) {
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
export const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

export function profileIdentityError(p: Profile, check = identifier) {
  if (!record(p) || p.schema !== 'Profile/v1' || !check(p.revision)) return 'BAD_VERSION'
  if (!selectorValid(p.selector, check)) return 'BAD_SELECTOR'
  return null
}

export function profileError(p: Profile, check = identifier) {
  const error = profileIdentityError(p, check)
  if (error) return error
  if (
    !only(p, [
      'schema',
      'revision',
      'selector',
      'rules',
      'title',
      'duration',
      'cover',
      'dimensions',
      'declarationRequired',
    ])
  )
    return 'UNKNOWN_RULE'
  return null
}

// A missing limit stops approval without erasing independent, usable limits.
// Registry lookup requires no errors. Direct evaluation reports all of them.
type Bounds = Partial<NonNullable<Profile['cover']>>
export interface Limits extends Pick<Profile, 'duration' | 'declarationRequired'> {
  titleRequired?: boolean
  title?: Omit<NonNullable<Profile['title']>, 'required'>
  dimensions?: Bounds & Pick<NonNullable<Profile['dimensions']>, 'basis'>
  cover?: Bounds
}

export function parseLimits(p: Profile, usesCover: boolean) {
  const errors: [keyof Limits, string][] = []
  const limits: Limits = {}
  const { title, duration, dimensions, cover, declarationRequired } = p
  if (title !== undefined) {
    if (!record(title)) errors.push(['title', 'UNKNOWN_METRIC'])
    else {
      if (!only(title, ['required', 'max', 'inclusive', 'unit'])) errors.push(['title', 'UNKNOWN_RULE'])
      const { required, max, inclusive, unit } = title
      if (typeof required === 'boolean') limits.titleRequired = required
      else errors.push(['title', 'UNKNOWN_REQUIREMENT'])
      if (
        typeof inclusive === 'boolean' &&
        Number.isSafeInteger(max) &&
        max >= 0 &&
        ['UTF8_BYTES', 'CODE_POINTS'].includes(unit)
      )
        limits.title = { max, inclusive, unit }
      else errors.push(['title', 'UNKNOWN_METRIC'])
    }
  }
  if (declarationRequired !== undefined) {
    if (typeof declarationRequired === 'boolean') limits.declarationRequired = declarationRequired
    else errors.push(['declarationRequired', 'UNKNOWN_RULE'])
  }
  if (duration !== undefined) {
    if (
      !only(duration, ['numerator', 'denominator', 'unit', 'durationBasis', 'inclusive']) ||
      !seconds(duration) ||
      typeof duration.inclusive !== 'boolean' ||
      !['PRIMARY_VIDEO', 'CONTAINER'].includes(duration.durationBasis)
    )
      errors.push(['duration', 'DURATION_UNKNOWN'])
    else limits.duration = duration
  }
  function bounds(key: 'dimensions' | 'cover', raw: NonNullable<Profile['cover']>) {
    const result: Bounds = {}
    const expected = key === 'dimensions' ? ['maxWidth', 'maxHeight', 'basis'] : ['maxWidth', 'maxHeight']
    if (!only(raw, expected)) errors.push([key, 'UNKNOWN_RULE'])
    if (positive(raw.maxWidth)) result.maxWidth = raw.maxWidth
    if (positive(raw.maxHeight)) result.maxHeight = raw.maxHeight
    if (result.maxWidth === undefined || result.maxHeight === undefined)
      errors.push([key, 'DIMENSION_UNKNOWN'])
    return result
  }
  if (dimensions !== undefined) {
    if (!record(dimensions) || !['DISPLAY', 'ENCODED'].includes(dimensions.basis))
      errors.push(['dimensions', 'DIMENSION_UNKNOWN'])
    else limits.dimensions = { basis: dimensions.basis, ...bounds('dimensions', dimensions) }
  }
  if (usesCover && cover !== undefined) {
    if (!record(cover)) errors.push(['cover', 'DIMENSION_UNKNOWN'])
    else limits.cover = bounds('cover', cover)
  }
  return { limits, errors }
}

export const validSupport = (value: unknown): value is Support =>
  value === 'SUPPORTED' || value === 'UNSUPPORTED' || value === 'UNKNOWN'

// Registry lookup validates the full declaration. A missing entry is legal
// in a partial map, but a misspelled key or an invalid value is not.
export function supportMapError(map: Evidence['supports']) {
  if (!record(map)) return 'MISSING_EVIDENCE'
  return only(map, actions) && Object.values(map).every(validSupport) ? null : 'INVALID_SUPPORT'
}

function sourceIdentityError(e: Evidence, check = identifier) {
  if (!record(e) || !check(e.revision) || !check(e.source) || !record(e.scope)) return 'MISSING_EVIDENCE'
  if (!only(e, ['revision', 'source', 'verifiedAt', 'expiresAt', 'revoked', 'scope', 'supports']))
    return 'UNKNOWN_EVIDENCE'
  return null
}

function scopeError(scope: Evidence['scope'], selector: Selector, check = identifier) {
  if (!selectorValid(selector, check) || !only(scope, [...keys, 'stableAccountId'])) return 'UNKNOWN_SCOPE'
  if (keys.some((k) => scope[k] !== undefined && scope[k] !== selector[k])) return 'WRONG_SCOPE'
  return null
}

// Resolve an account binding independently of expiration and action support.
// An unknown scope cannot prove that a conflicting rule belongs elsewhere.
export function boundAccount(p: Profile) {
  if (profileError(p) || sourceIdentityError(p.rules) || scopeError(p.rules.scope, p.selector)) return
  const id = p.rules.scope.stableAccountId
  return identifier(id) ? id : undefined
}

// Source identity, scope and lifetime also govern the platform's limits.
// The action table is a separate claim made by that source.
export function sourceError(
  e: Evidence, selector: Selector, now: number, id?: string, account = false, check = identifier
) {
  const identity = sourceIdentityError(e, check)
  if (identity) return identity
  if (e.revoked !== undefined && e.revoked !== false) return 'REVOKED'
  if (!validTime(now) || !validTime(e.verifiedAt) || !validTime(e.expiresAt)) return 'TIME_UNKNOWN'
  if (e.verifiedAt > now) return 'NOT_YET_VALID'
  if (now >= e.expiresAt) return 'EXPIRED'
  const scope = e.scope
  const error = scopeError(scope, selector, check)
  if (error) return error
  if (
    account &&
    (!check(id) ||
      scope.stableAccountId !== id ||
      scope.platform !== selector.platform ||
      scope.entry !== selector.entry)
  )
    return 'WRONG_ACCOUNT'
  if (scope.stableAccountId !== undefined && (!check(id) || scope.stableAccountId !== id))
    return 'WRONG_ACCOUNT'
  return null
}
