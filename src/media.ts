import type { Asset, Decision, Facts } from './types.js'
import { type Limits, only, positive, present, record, seconds } from './contracts.js'

const sha = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const imageFormats = ['png_pipe', 'jpeg_pipe', 'webp_pipe']
const videoFormats = [['mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2'], ['matroska', 'webm'], ['avi'], ['mpegts']]

export function conflictingAssets(facts: Facts) {
  const id = facts?.video?.sha256
  return sha(id) && id === facts?.cover?.sha256
}

function covered(r: Asset['report']) {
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
    return false
  const indexes = new Set<number>()
  for (const row of inv) {
    if (
      !record(row) ||
      !Number.isSafeInteger(row.index) ||
      row.index < 0 ||
      indexes.has(row.index) ||
      !['video', 'audio'].includes(row.kind) ||
      row.attached !== false
    )
      return false
    indexes.add(row.index)
  }
  // This is a one-to-one correspondence. Neither record order nor default flags
  // have to match, but two checks for a single stream cannot cover its sibling.
  return rows.every(
    (c) =>
      record(c) &&
      indexes.delete(c.index) &&
      c.status === 'COMPLETE' &&
      c.mode === 'FULL' &&
      c.reason === 'EOF' &&
      c.exitCode === 0 &&
      positive(c.frames)
  )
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
  if (s.rotation === undefined) return null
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
  if (!asset.byteLength || !covered(r)) {
    unknown(name, 'INSUFFICIENT_COVERAGE')
    return
  }
  const conflict = contradiction(r)
  if (conflict) {
    unknown(name + '.report.' + conflict, 'CONFLICTING_REPORT')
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
