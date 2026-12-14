import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { safeReleaseTag, selectWindowsAsset } = require('../main/ps5emulators.js');

const digest = 'sha256:' + 'a'.repeat(64);

test('selects only the allow-listed official Windows release asset', () => {
  const release = {
    assets: [
      { name: 'sharpemu-0.0.9-linux-x64.tar.gz', browser_download_url: 'https://github.com/sharpemu/sharpemu/releases/download/v1/linux.tar.gz', digest, size: 10 },
      { name: 'sharpemu-0.0.9-win-x64.zip', browser_download_url: 'https://github.com/sharpemu/sharpemu/releases/download/v1/windows.zip', digest, size: 20 },
    ],
  };
  const selected = selectWindowsAsset(release, 'sharpemu');
  assert.equal(selected.name, 'sharpemu-0.0.9-win-x64.zip');
  assert.equal(selected.size, 20);
  assert.equal(selected.digest, 'a'.repeat(64));
});

test('rejects a missing SHA-256 digest and non-GitHub download URLs', () => {
  assert.throws(() => selectWindowsAsset({
    assets: [{ name: 'sharpemu-win-x64.zip', browser_download_url: 'https://github.com/sharpemu/sharpemu/releases/download/v1/a.zip' }],
  }, 'sharpemu'), /SHA-256/);

  assert.throws(() => selectWindowsAsset({
    assets: [{ name: 'sharpemu-win-x64.zip', browser_download_url: 'https://example.com/a.zip', digest }],
  }, 'sharpemu'), /official GitHub/);
});

test('rejects unknown projects and unsafe release tags', () => {
  assert.throws(() => selectWindowsAsset({ assets: [] }, 'unknown'), /Unknown/);
  assert.equal(safeReleaseTag('v0.3.7'), true);
  assert.equal(safeReleaseTag('release-2026_12'), true);
  assert.equal(safeReleaseTag('../outside'), false);
  assert.equal(safeReleaseTag('tag with spaces'), false);
});
