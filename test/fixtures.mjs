import { evaluate, exampleCapabilities, exampleProfiles } from '../dist/index.js'
const time = (n, d = 1) => ({ unit: 's', numerator: String(n), denominator: String(d) })
function media(sha = 'a'.repeat(64)) {
  return {
    sha256: sha,
    byteLength: 42,
    primary: 0,
    report: {
      schema: 'Inspection/v1',
      status: 'COMPLETE',
      mode: 'FULL',
      inputSha256: sha,
      byteLength: 42,
      configDigest: '1'.repeat(64),
      toolchainDigest: '2'.repeat(64),
      format: 'mov',
      inventoryComplete: true,
      containerDuration: time(3),
      streamInventory: [
        {
          index: 0,
          kind: 'video',
          attached: false,
          width: 320,
          height: 240,
          displayWidth: 240,
          displayHeight: 320,
          streamDuration: time(2),
        },
      ],
      checkedStreams: [
        { index: 0, status: 'COMPLETE', mode: 'FULL', reason: 'EOF', exitCode: 0, frames: 50 },
      ],
    },
  }
}
function cover() {
  const result = media('b'.repeat(64))
  result.report.format = 'png_pipe'
  result.report.checkedStreams[0].frames = 1
  return result
}
function input(i = 0) {
  const p = exampleProfiles()[i],
    cap = exampleCapabilities(p, 'account-1'),
    facts = { video: media() },
    fields = { title: '北碚游' }
  cap.requested = ['UPLOAD']
  return { p, cap, facts, fields, run: (now = 50) => evaluate(p, facts, fields, cap, now) }
}
export { input, time, cover, media }
