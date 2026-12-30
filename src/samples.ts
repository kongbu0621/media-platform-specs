import type { Capabilities, Evidence, Profile, Selector } from './types.js'

function example(selector: Selector, source: string, id?: string): Evidence {
  return {
    source,
    revision: 'fixture-1',
    verifiedAt: 0,
    expiresAt: 4102444800000,
    scope: { ...selector, ...(id ? { stableAccountId: id } : {}) },
    // Keep this fixture explicit. A new action must never inherit permission.
    supports: {
      UPLOAD: 'SUPPORTED',
      SUBMIT: 'SUPPORTED',
      QUERY: 'SUPPORTED',
      SCHEDULE: 'UNSUPPORTED',
      COVER: 'SUPPORTED',
      VISIBILITY: 'SUPPORTED',
    },
  }
}

/** Fictional profiles only. No real-world permissions or limits are represented. */
export function exampleProfiles(): Profile[] {
  return ['alpha', 'beta'].map((platform) => {
    const selector = {
      platform,
      entry: 'preview',
      region: 'test',
      accountType: 'fixture',
      contentType: 'video',
    }
    const alpha = platform === 'alpha'
    return {
      schema: 'Profile/v1',
      revision: 'r1',
      selector,
      rules: example(selector, 'example-rules'),
      title: {
        unit: alpha ? 'CODE_POINTS' : 'UTF8_BYTES',
        max: alpha ? 4 : 8,
        inclusive: true,
        required: true,
      },
      cover: { maxWidth: 4096, maxHeight: 4096 },
    }
  })
}
export function exampleCapabilities(p: Profile, stableAccountId: string): Capabilities {
  return {
    stableAccountId,
    requested: ['UPLOAD', 'SUBMIT'],
    adapter: example(p.selector, 'example-adapter'),
    account: example(p.selector, 'example-account', stableAccountId),
  }
}
