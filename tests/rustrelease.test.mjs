import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { verifyRelease } = require('../scripts/verify-rust-release.js');

function assetEntry(name, bytes) {
  const digest = crypto.createHash('sha512').update(bytes).digest('base64');
  return `  - url: ${name}\n    sha512: ${digest}\n    size: ${bytes.length}\n`;
}

test('verifies Rust setup, portable ZIP and updater hashes', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-release-verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const version = '2.0.1';
  const setupName = `PS5-Game-Launcher-Setup-${version}.exe`;
  const zipName = `PS5-Game-Launcher-${version}-win-x64.zip`;
  const setup = Buffer.from('setup fixture');
  const zip = Buffer.from('portable fixture');
  fs.writeFileSync(path.join(dir, setupName), setup);
  fs.writeFileSync(path.join(dir, zipName), zip);
  const setupHash = crypto.createHash('sha512').update(setup).digest('base64');
  fs.writeFileSync(path.join(dir, 'latest.yml'),
    `version: ${version}\nfiles:\n${assetEntry(setupName, setup)}${assetEntry(zipName, zip)}path: ${setupName}\nsha512: ${setupHash}\n`);

  assert.deepEqual(verifyRelease(dir, version), { setupName, zipName, latestName: 'latest.yml' });
});

test('rejects a release with mismatched updater metadata', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps5-release-bad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const version = '2.0.1';
  const setupName = `PS5-Game-Launcher-Setup-${version}.exe`;
  const zipName = `PS5-Game-Launcher-${version}-win-x64.zip`;
  const setup = Buffer.from('setup fixture');
  const zip = Buffer.from('portable fixture');
  fs.writeFileSync(path.join(dir, setupName), setup);
  fs.writeFileSync(path.join(dir, zipName), zip);
  fs.writeFileSync(path.join(dir, 'latest.yml'),
    `version: ${version}\nfiles:\n${assetEntry(setupName, setup)}  - url: ${zipName}\n    sha512: wrong\n    size: ${zip.length}\npath: ${setupName}\n`);
  assert.throws(() => verifyRelease(dir, version), /SHA-512/);
});
