import assert from 'node:assert/strict';

import {
  compareVersions,
  parseGithubRelease,
} from '../src/update/github-release.ts';

const HASH = `sha256:${'ab'.repeat(32)}`;

function release(overrides = {}) {
  return {
    tag_name: 'v0.1.2',
    html_url: 'https://github.com/Supernova70/Ridex/releases/tag/v0.1.2',
    body: 'Stable update',
    published_at: '2026-11-05T10:00:00Z',
    draft: false,
    prerelease: false,
    assets: [
      {
        name: 'RideX-Companion-v0.1.2.apk',
        browser_download_url:
          'https://github.com/Supernova70/Ridex/releases/download/v0.1.2/RideX-Companion-v0.1.2.apk',
        size: 42_000_000,
        digest: HASH,
        state: 'uploaded',
      },
    ],
    ...overrides,
  };
}

assert.equal(compareVersions('0.1.2', '0.1.1'), 1);
assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);
assert.equal(compareVersions('0.9.9', '1.0.0'), -1);
assert.throws(() => compareVersions('0.1.2-beta', '0.1.1'), /Invalid semantic version/);

const parsed = parseGithubRelease(release());
assert.equal(parsed.version, '0.1.2');
assert.equal(parsed.apk.sha256, 'ab'.repeat(32));
assert.equal(parsed.apk.name, 'RideX-Companion-v0.1.2.apk');

assert.throws(() => parseGithubRelease(release({ prerelease: true })), /stable/);
assert.throws(() => parseGithubRelease(release({ draft: true })), /stable/);
assert.throws(
  () => parseGithubRelease(release({ tag_name: 'v0.1.2-beta' })),
  /Invalid semantic version/,
);
assert.throws(
  () => parseGithubRelease(release({ html_url: 'http://github.com/bad' })),
  /page URL/,
);
assert.throws(
  () => parseGithubRelease(release({ assets: [] })),
  /exactly one RideX-Companion-v0.1.2.apk/,
);
assert.throws(
  () =>
    parseGithubRelease(
      release({
        assets: [{ ...release().assets[0], digest: null }],
      }),
    ),
  /SHA-256/,
);
assert.throws(
  () =>
    parseGithubRelease(
      release({
        assets: [{ ...release().assets[0], size: 300 * 1024 * 1024 }],
      }),
    ),
  /unsafe/,
);

console.log('Updater metadata tests passed.');

assert.throws(() => compareVersions('9007199254740993.0.0', '1.0.0'), /Invalid semantic version/);
for (const url of [
  'https://github.com/another/repo/releases/tag/v0.1.2',
  'https://user@github.com/Supernova70/Ridex/releases/tag/v0.1.2',
  `${release().html_url}?redirect=1`,
]) {
  assert.throws(() => parseGithubRelease(release({ html_url: url })), /page URL/);
}
assert.throws(() => parseGithubRelease(release({ assets: [{
  ...release().assets[0],
  browser_download_url: release().assets[0].browser_download_url.replace('/v0.1.2/', '/v0.1.1/'),
}] })), /APK URL/);
console.log('Updater repository, asset-tag binding and numeric-version regressions passed.');
