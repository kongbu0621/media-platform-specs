export const actions = Object.freeze([
  'UPLOAD',
  'SUBMIT',
  'QUERY',
  'SCHEDULE',
  'COVER',
  'VISIBILITY',
  'DRAFT',
] as const)
export type Action = (typeof actions)[number]
export type Support = 'SUPPORTED' | 'UNSUPPORTED' | 'UNKNOWN'
export type Result = 'ALLOW' | 'BLOCK' | 'UNRESOLVED'
export interface Selector {
  platform: string
  entry: string
  region: string
  accountType: string
  contentType: string
}
export interface Evidence {
  revision: string
  source: string
  verifiedAt: number
  expiresAt: number
  revoked?: boolean
  scope: Partial<Selector> & { stableAccountId?: string }
  supports: Partial<Record<Action, Support>>
}
export interface Capabilities {
  stableAccountId: string
  adapter: Evidence
  account: Evidence
  requested: readonly Action[]
  requireQuery?: boolean
}
export interface Fraction {
  numerator: string
  denominator: string
  unit: 's' | 'ms'
}
export interface MeasuredTime extends Fraction {
  source?: 'duration_ts' | 'format.duration'
}
export interface Profile {
  schema: 'Profile/v1'
  revision: string
  selector: Selector
  rules: Evidence
  title?: { unit: 'CODE_POINTS' | 'UTF8_BYTES'; max: number; inclusive: boolean; required: boolean }
  declarationRequired?: boolean
  duration?: Fraction & { durationBasis: 'PRIMARY_VIDEO' | 'CONTAINER'; inclusive: boolean }
  dimensions?: { basis: 'ENCODED' | 'DISPLAY'; maxWidth: number; maxHeight: number }
  cover?: { maxWidth: number; maxHeight: number }
}
type Frozen<T> = { readonly [K in keyof T]: Frozen<T[K]> }
/** Immutable registry result. Clone into a Profile to edit a new revision. */
export type ResolvedProfile = Frozen<Profile>

export interface Fields {
  title?: string
  description?: string
  tags?: readonly string[]
  declaration?: boolean
  visibility?: string
  scheduleAt?: number
}
export interface Asset {
  sha256: string
  byteLength: number
  primary: number
  report: {
    schema: 'Inspection/v1'
    diagnostics?: Readonly<Record<string, string>>
    inspector?: string
    tools?: { ffprobe: string | null; ffmpeg: string | null }
    reason?: string
    sampleMs?: number | null
    inputSha256: string | null
    byteLength: number | null
    configDigest: string
    toolchainDigest: string
    inventoryComplete: boolean
    status: string
    mode: string
    format: string | null
    containerDuration: MeasuredTime | null
    streamInventory: readonly {
      index: number
      kind: string
      attached: boolean
      width: number | null
      height: number | null
      rotation?: number | null
      pixelAspect?: string | null
      timeBase?: string | null
      declaredFrames?: string | null
      displayWidth: number | null
      displayHeight: number | null
      streamDuration: MeasuredTime | null
    }[]
    checkedStreams: readonly {
      index: number
      mode: string
      status: string
      frames: number
      reason: string
      exitCode: number | null
      /** Decoded ticks in the output clock, independent of the stream's time base. */
      range?: { start: string; end: string; timeBase: string } | null
    }[]
  }
}
export interface Facts {
  video?: Asset
  cover?: Asset
}
export interface Finding {
  /** The condition applies to the request, all writes, or one named action. */
  scope: 'ALL' | 'WRITES' | Action
  state: Exclude<Result, 'ALLOW'>
  path: string
  code: string
  hint: string
  actual?: unknown
  limit?: unknown
  unit?: string
  basis?: string
  streamIndex?: number
}

export interface EvidenceSummary {
  digest: string | null
  reason: string | null
  supports: Partial<Record<Action, Support>>
}
export interface Decision {
  schema: 'Decision/v1'
  /** Null only when the evaluation time itself is invalid. */
  asOf: number | null
  profileDigest: string
  inputDigest: string
  capabilityDigest: string
  state: Result
  actions: Partial<Record<Action, Result>>
  window: { startsAt: number; expiresAt: number } | null
  evidence: Record<'rules' | 'adapter' | 'account', EvidenceSummary>
  issues: Finding[]
  measurements: {
    path: string
    actual: unknown
    limit: unknown
    unit: string
    basis?: string
    streamIndex?: number
  }[]
}
