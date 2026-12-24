import { expect, test } from 'vite-plus/test';

import { imageTag } from '../src/images.ts';

test.each([
  ['100.3.0', '100.3.0'],
  ['100.1.0-next.0', '100.1.0-next.0'],
  ['100.3.1-nightly.5', 'nightly'],
])('an app with convex-release %s builds on the published image tag %s', (packageVersion, tag) => {
  expect(imageTag(packageVersion)).toBe(tag);
});
