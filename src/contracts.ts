import type { Evidence, Fraction, Profile, Selector } from './types.js'

export const record = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v)
export const only = (v: object, keys: readonly string[]) =>
  record(v) && Object.keys(v).every((k) => keys.includes(k))
export const present = (s: unknown): s is string => typeof s === 'string' && s.trim() !== '' && s === s.trim()
export const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0
export const keys = ['platform', 'entry', 'region', 'accountType', 'contentType'] as const
export const selectorValid = (s: Selector) => only(s, keys) && keys.every((k) => present(s[k]))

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

export function profileError(p: Profile) {
  if (!record(p) || p.schema !== 'Profile/v1' || !present(p.revision)) return 'BAD_VERSION'
  if (!selectorValid(p.selector)) return 'BAD_SELECTOR'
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

// Use the same rule vocabulary at lookup and evaluation. Resolve checks the
// complete profile. Evaluation checks only the fields used by this operation.
export type Limits = Pick<Profile, 'title' | 'duration' | 'dimensions' | 'cover' | 'declarationRequired'>
export function ruleErrors(p: Profile, usesCover: boolean) {
  const errors: [keyof Limits, string][] = []
  const { title, duration, dimensions, cover, declarationRequired } = p
  if (
    title !== undefined &&
    (!only(title, ['required', 'max', 'inclusive', 'unit']) ||
      typeof title.required !== 'boolean' ||
      typeof title.inclusive !== 'boolean' ||
      !Number.isSafeInteger(title.max) ||
      title.max < 0 ||
      !['UTF8_BYTES', 'CODE_POINTS'].includes(title.unit))
  )
    errors.push(['title', 'UNKNOWN_METRIC'])
  if (declarationRequired !== undefined && typeof declarationRequired !== 'boolean')
    errors.push(['declarationRequired', 'UNKNOWN_RULE'])
  if (
    duration !== undefined &&
    (!only(duration, ['numerator', 'denominator', 'unit', 'durationBasis', 'inclusive']) ||
      !seconds(duration) ||
      typeof duration.inclusive !== 'boolean' ||
      !['PRIMARY_VIDEO', 'CONTAINER'].includes(duration.durationBasis))
  )
    errors.push(['duration', 'DURATION_UNKNOWN'])
  if (
    dimensions !== undefined &&
    (!only(dimensions, ['basis', 'maxWidth', 'maxHeight']) ||
      !['DISPLAY', 'ENCODED'].includes(dimensions.basis) ||
      !positive(dimensions.maxWidth) ||
      !positive(dimensions.maxHeight))
  )
    errors.push(['dimensions', 'DIMENSION_UNKNOWN'])
  if (
    usesCover &&
    cover !== undefined &&
    (!only(cover, ['maxWidth', 'maxHeight']) || !positive(cover.maxWidth) || !positive(cover.maxHeight))
  )
    errors.push(['cover', 'DIMENSION_UNKNOWN'])
  return errors
}

export function evidenceError(e: Evidence, selector: Selector, now: number, id?: string, account = false) {
  if (!record(e) || !present(e.revision) || !present(e.source) || !record(e.scope) || !record(e.supports))
    return 'MISSING_EVIDENCE'
  if (!only(e, ['revision', 'source', 'verifiedAt', 'expiresAt', 'revoked', 'scope', 'supports']))
    return 'UNKNOWN_EVIDENCE'
  if (e.revoked !== undefined && e.revoked !== false) return 'REVOKED'
  if (!validTime(now) || !validTime(e.verifiedAt) || !validTime(e.expiresAt)) return 'TIME_UNKNOWN'
  if (e.verifiedAt > now) return 'NOT_YET_VALID'
  if (now >= e.expiresAt) return 'EXPIRED'
  const scope = e.scope
  if (!selectorValid(selector) || !only(scope, [...keys, 'stableAccountId'])) return 'UNKNOWN_SCOPE'
  if (keys.some((k) => scope[k] !== undefined && scope[k] !== selector[k])) return 'WRONG_SCOPE'
  if (
    account &&
    (!present(id) ||
      scope.stableAccountId !== id ||
      scope.platform !== selector.platform ||
      scope.entry !== selector.entry)
  )
    return 'WRONG_ACCOUNT'
  if (scope.stableAccountId !== undefined && (!present(id) || scope.stableAccountId !== id))
    return 'WRONG_ACCOUNT'
  return null
}
