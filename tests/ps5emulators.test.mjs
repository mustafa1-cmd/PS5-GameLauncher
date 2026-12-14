import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { safeReleaseTag, selectWindowsAsset, hasWindowsExecutable } = require('../main/ps5emulators.js');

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

test('matches the official Windows asset patterns for all supported projects', () => {
  const cases = [
    ['kytyps5', 'KytyPS5/KytyPS5', 'KytyPS5-2026-12-04-Windows-x64.zip'],
    ['sharpemu', 'sharpemu/sharpemu', 'sharpemu-0.0.9-win-x64.zip'],
    ['ps5pcem', 'iStark/PS5PCEM', 'PS5PCEM-0.3.7-windows-x64-portable.zip'],
  ];
  for (const [id, repo, name] of cases) {
    const selected = selectWindowsAsset({
      assets: [{
        name,
        browser_download_url: 'https://github.com/' + repo + '/releases/download/v1/' + name,
        digest,
        size: 1024,
      }],
    }, id);
    assert.equal(selected.name, name);
  }
});

test('rejects a missing SHA-256 digest and non-GitHub download URLs', () => {
  assert.throws(() => selectWindowsAsset({
    assets: [{ name: 'sharpemu-win-x64.zip', browser_download_url: 'https://github.com/sharpemu/sharpemu/releases/download/v1/a.zip' }],
  }, 'sharpemu'), /SHA-256/);

  assert.throws(() => selectWindowsAsset({
    assets: [{ name: 'sharpemu-win-x64.zip', browser_download_url: 'https://example.com/a.zip', digest }],
  }, 'sharpemu'), /official GitHub Releases/i);

  assert.throws(() => selectWindowsAsset({
    assets: [{ name: 'sharpemu-win-x64.zip', browser_download_url: 'https://github.com/other/repo/releases/download/v1/a.zip', digest }],
  }, 'sharpemu'), /official GitHub Releases/i);
});

test('rejects unknown projects and unsafe release tags', () => {
  assert.throws(() => selectWindowsAsset({ assets: [] }, 'unknown'), /Unknown/);
  assert.equal(safeReleaseTag('v0.3.7'), true);
  assert.equal(safeReleaseTag('release-2026_12'), true);
  assert.equal(safeReleaseTag('../outside'), false);
  assert.equal(safeReleaseTag('tag with spaces'), false);
});


test('requires an executable in the extracted Windows release payload', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ps5emu-archive-check-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await fs.mkdir(path.join(root, 'config'), { recursive: true });
  await fs.writeFile(path.join(root, 'config', 'settings.json'), '{}');
  assert.equal(await hasWindowsExecutable(root), false);

  await fs.mkdir(path.join(root, 'release', 'bin'), { recursive: true });
  await fs.writeFile(path.join(root, 'release', 'bin', 'Emulator.EXE'), 'fixture');
  assert.equal(await hasWindowsExecutable(root), true);
});
