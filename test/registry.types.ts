// Test the package declaration a consumer resolves, including nested fields.
import {
  createRegistry,
  evaluate,
  exampleCapabilities,
  exampleProfiles,
  type Profile,
} from '@kongbu0621/media-platform-specs'

const draft = exampleProfiles()[0]!
draft.title!.max = 8
const result = createRegistry([draft]).resolve(draft.selector, 50)
if (result.ok) {
  const profile = result.profile
  const next: Profile = structuredClone(profile)
  next.title!.max = 6
  next.rules.supports.UPLOAD = 'UNKNOWN'
  evaluate(profile, {}, {}, exampleCapabilities(profile, 'example'), 50)
  // @ts-expect-error A resolved revision is frozen.
  profile.revision = 'r2'
  // @ts-expect-error The selector is part of the same immutable snapshot.
  profile.selector.entry = 'next'
  // @ts-expect-error Optional limits are immutable too.
  profile.title!.max = 2
  // @ts-expect-error A partial support map must not become writable.
  profile.rules.supports.UPLOAD = 'SUPPORTED'
  // @ts-expect-error Account binding cannot change in place.
  delete profile.rules.scope.stableAccountId
}
