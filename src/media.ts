import type { Asset, Decision } from './types.js'
import { type Limits, only, positive, record, seconds } from './contracts.js'

const sha = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const imageFormats = ['png_pipe', 'jpeg_pipe', 'webp_pipe']
const videoFormats = ['mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2', 'matroska', 'webm', 'avi', 'mpegts']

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

function matchesKind(name: 'video' | 'cover', r: Asset['report']) {
  const format = r.format
  if (typeof format !== 'string') return false
  return name === 'video'
    ? format.split(',').every((f) => videoFormats.includes(f))
    : imageFormats.includes(format) && r.streamInventory.length === 1 && r.checkedStreams[0]?.frames === 1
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
  const inv = r.streamInventory
  const pos = inv.findIndex((s) => s.index === asset.primary && s.kind === 'video')
  const selected = inv[pos]
  if (!selected) {
    unknown(name + '.primary', 'MISSING_PRIMARY')
    return
  }
  if (inv.filter((s) => s.kind === 'video').length !== 1) unknown(name, 'EXTRA_VIDEO')
  if (!matchesKind(name, r)) unknown(name, 'UNEXPECTED_MEDIA')
  const streamIndex = selected.index
  const prefix = name + '.report.streamInventory[' + pos + '].'
  const limits = name === 'cover' ? rules.cover : rules.dimensions
  if (limits) {
    const basis = name === 'cover' ? 'ENCODED' : rules.dimensions!.basis
    const fields =
      basis === 'DISPLAY' ? (['displayWidth', 'displayHeight'] as const) : (['width', 'height'] as const)
    for (const key of fields) {
      const limit = key === 'width' || key === 'displayWidth' ? limits.maxWidth : limits.maxHeight
      const actual = selected[key],
        path = prefix + key
      if (!positive(actual)) unknown(path, 'DIMENSION_UNKNOWN')
      else measure({ path, actual, limit, unit: 'px', basis, streamIndex }, actual > limit)
    }
  }
  const rule = rules.duration
  if (name !== 'video' || !rule) return
  const basis = rule.durationBasis
  const byStream = basis === 'PRIMARY_VIDEO'
  const value = byStream ? selected.streamDuration : r.containerDuration
  const path = byStream ? prefix + 'streamDuration' : 'video.report.containerDuration'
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
  // Retain both original units. Convert to seconds only for exact comparison.
  const delta = a.n * b.d - b.n * a.d
  measure(
    {
      path,
      actual: { ...value },
      limit: { ...rule },
      unit: rule.unit,
      basis,
      ...(byStream ? { streamIndex } : {}),
    },
    rule.inclusive ? delta > 0n : delta >= 0n
  )
}
