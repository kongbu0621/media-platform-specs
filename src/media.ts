import type { Asset, Decision, Facts } from './types.js'
import { type Limits, only, positive, present, record, seconds } from './contracts.js'

const sha = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const imageFormats = ['png_pipe', 'jpeg_pipe', 'webp_pipe']
const videoFormats = [['mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2'], ['matroska', 'webm'], ['avi'], ['mpegts']]

export function conflictingAssets(facts: Facts) {
  const id = facts?.video?.sha256
  return sha(id) && id === facts?.cover?.sha256
}

type Decode = Asset['report']['checkedStreams'][number]

function validRange(range: Decode['range']) {
  if (range === undefined) return true // Older projections omit this field.
  return (
    range !== null &&
    record(range) &&
    typeof range.start === 'string' &&
    /^-?\d{1,64}$/.test(range.start) &&
    typeof range.end === 'string' &&
    /^-?\d{1,64}$/.test(range.end) &&
    typeof range.timeBase === 'string' &&
    /^[1-9]\d*\/[1-9]\d*$/.test(range.timeBase) &&
    BigInt(range.start) <= BigInt(range.end)
  )
}

const incomplete = { code: 'INSUFFICIENT_COVERAGE', path: '' }
const disputed = (key: string) => ({ code: 'CONFLICTING_REPORT', path: '.report.' + key })

function coverageIssue(r: Asset['report']) {
  const inv = r.streamInventory,
    rows = r.checkedStreams
  if (
    r.inventoryComplete !== true ||
    r.status !== 'COMPLETE' ||
    r.mode !== 'FULL' ||
    !Array.isArray(inv) ||
    !Array.isArray(rows) ||
    !inv.length ||
    inv.length !== rows.length
  )
    return incomplete
  const indexes = new Map<number, number>()
  for (const [pos, row] of inv.entries()) {
    if (
      !record(row) ||
      !Number.isSafeInteger(row.index) ||
      row.index < 0 ||
      indexes.has(row.index) ||
      !['video', 'audio'].includes(row.kind) ||
      row.attached !== false
    )
      return incomplete
    indexes.set(row.index, pos)
  }
  // Match by stream ID exactly once. Paths use each array's own positions.
  for (const [i, c] of rows.entries()) {
    if (
      !record(c) ||
      c.status !== 'COMPLETE' ||
      c.mode !== 'FULL' ||
      c.reason !== 'EOF' ||
      c.exitCode !== 0 ||
      !positive(c.frames)
    )
      return incomplete
    const pos = indexes.get(c.index)
    if (pos === undefined) return incomplete
    indexes.delete(c.index)
    const { kind, declaredFrames } = inv[pos]!
    // Inspection/v1 uses a lower bound on video frames. Audio packets are
    // not decoded frames. The decoder clock is independent of the input clock.
    if (
      declaredFrames != null &&
      (typeof declaredFrames !== 'string' ||
        !/^\d{1,30}$/.test(declaredFrames) ||
        (kind === 'video' && BigInt(declaredFrames) > BigInt(c.frames)))
    )
      return disputed('streamInventory[' + pos + '].declaredFrames')
    if (!validRange(c.range)) return disputed('checkedStreams[' + i + '].range')
  }
  const conflict = contradiction(r)
  return conflict ? disputed(conflict) : null
}

// Inspection/v1 projections can omit metadata. When present, it must be
// consistent with a successful FULL inspection before using its measurements.
function contradiction(r: Asset['report']) {
  if (r.inspector !== undefined && !present(r.inspector)) return 'inspector'
  if (r.reason !== undefined && r.reason !== 'REQUEST_COVERED') return 'reason'
  if (r.sampleMs !== undefined && r.sampleMs !== null) return 'sampleMs'
  if (r.tools !== undefined && (!record(r.tools) || !present(r.tools.ffmpeg) || !present(r.tools.ffprobe)))
    return 'tools'
  return null
}

function matchesKind(name: 'video' | 'cover', r: Asset['report']) {
  const format = r.format
  if (typeof format !== 'string') return false
  if (name === 'cover')
    return (
      imageFormats.includes(format) && r.streamInventory.length === 1 && r.checkedStreams[0]?.frames === 1
    )
  const aliases = format.split(',')
  return (
    new Set(aliases).size === aliases.length &&
    videoFormats.some((group) => aliases.every((f) => group.includes(f)))
  )
}

type Stream = Asset['report']['streamInventory'][number]

// Check the inspector's stated transform without deriving a replacement value.
function displayConflict(s: Stream, key: 'displayWidth' | 'displayHeight') {
  if (s.pixelAspect !== undefined && s.pixelAspect !== '1:1') return 'pixelAspect'
  if (s.rotation === undefined) {
    // A projection can omit the angle. A quarter turn can only preserve or
    // swap the two known axes. Never choose an angle or fill a missing value.
    if (!positive(s.width) || !positive(s.height)) return null
    if (s[key] !== s.width && s[key] !== s.height) return key
    return s.width !== s.height && s.displayWidth === s.displayHeight ? key : null
  }
  if (s.rotation === null || ![0, 90, 180, 270].includes(s.rotation)) return 'rotation'
  const swap = s.rotation === 90 || s.rotation === 270
  const encoded = (key === 'displayWidth') !== swap ? s.width : s.height
  return s[key] === encoded ? null : key
}

function wholeTicks(seconds: { n: bigint; d: bigint }, base: string | null) {
  const pair = typeof base === 'string' && /^([1-9]\d{0,15})\/([1-9]\d{0,15})$/.exec(base)
  if (!pair) return false
  return (seconds.n * BigInt(pair[2]!)) % (seconds.d * BigInt(pair[1]!)) === 0n
}

export type Measurement = Decision['measurements'][number]
export interface Reporter {
  unknown: (path: string, code: string) => void
  block: (path: string, code: string, hint: string) => void
  measure: (m: Measurement, exceeded: boolean) => void
}

export function media(asset: Asset | undefined, name: 'video' | 'cover', rules: Limits, reporter: Reporter) {
  const { unknown, block, measure } = reporter
  const r = asset?.report
  if (
    !asset ||
    !r ||
    !sha(asset.sha256) ||
    r.inputSha256 !== asset.sha256 ||
    !Number.isSafeInteger(asset.byteLength) ||
    asset.byteLength < 0 ||
    r.byteLength !== asset.byteLength ||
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
  const issue = asset.byteLength ? coverageIssue(r) : incomplete
  if (issue) {
    unknown(name + issue.path, issue.code)
    return
  }
  if (!matchesKind(name, r)) {
    unknown(name, 'UNEXPECTED_MEDIA')
    return
  }
  // Container duration does not depend on a selected stream.
  const rule = name === 'video' ? rules.duration : undefined
  if (rule?.durationBasis === 'CONTAINER')
    checkDuration(rule, r.containerDuration, 'video.report.containerDuration', reporter)
  const inv = r.streamInventory
  const pos = inv.findIndex((s) => s.index === asset.primary && s.kind === 'video')
  const selected = inv[pos]
  if (!selected) {
    unknown(name + '.primary', 'MISSING_PRIMARY')
    return
  }
  if (inv.filter((s) => s.kind === 'video').length !== 1) unknown(name, 'EXTRA_VIDEO')
  const streamIndex = selected.index
  const prefix = name + '.report.streamInventory[' + pos + '].'
  const limits = name === 'cover' ? rules.cover : rules.dimensions
  if (limits) {
    const basis = name === 'cover' ? 'ENCODED' : rules.dimensions!.basis
    const fields =
      basis === 'DISPLAY' ? (['displayWidth', 'displayHeight'] as const) : (['width', 'height'] as const)
    for (const key of fields) {
      const limit = key === 'width' || key === 'displayWidth' ? limits.maxWidth : limits.maxHeight
      if (limit === undefined) continue
      const actual = selected[key],
        path = prefix + key
      if (!positive(actual)) unknown(path, 'DIMENSION_UNKNOWN')
      else {
        const reason =
          key === 'displayWidth' || key === 'displayHeight' ? displayConflict(selected, key) : null
        if (reason) {
          unknown(prefix + reason, 'CONFLICTING_REPORT')
          if (reason === 'rotation' || reason === 'pixelAspect') break
        } else measure({ path, actual, limit, unit: 'px', basis, streamIndex }, actual > limit)
      }
    }
  }
  if (rule?.durationBasis === 'PRIMARY_VIDEO')
    checkDuration(rule, selected.streamDuration, prefix + 'streamDuration', reporter, selected)
}

function checkDuration(
  rule: NonNullable<Limits['duration']>,
  value: Asset['report']['containerDuration'],
  path: string,
  { unknown, measure }: Reporter,
  stream?: Stream
) {
  const basis = rule.durationBasis
  const byStream = basis === 'PRIMARY_VIDEO'
  const a = seconds(value),
    b = seconds(rule)
  if (
    !value ||
    !a ||
    !b ||
    !only(value, ['numerator', 'denominator', 'unit', 'source']) ||
    (value.source !== undefined && value.source !== (byStream ? 'duration_ts' : 'format.duration'))
  ) {
    unknown(path, 'DURATION_UNKNOWN')
    return
  }
  if (stream && stream.timeBase !== undefined && !wholeTicks(a, stream.timeBase)) {
    unknown(path, 'CONFLICTING_REPORT')
    return
  }
  // Retain both original units. Convert to seconds only for exact comparison.
  const delta = a.n * b.d - b.n * a.d
  measure(
    {
      path,
      actual: { ...value },
      limit: { ...rule },
      unit: rule.unit,
      basis,
      ...(stream ? { streamIndex: stream.index } : {}),
    },
    rule.inclusive ? delta > 0n : delta >= 0n
  )
}
