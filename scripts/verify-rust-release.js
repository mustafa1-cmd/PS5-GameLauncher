// Verifies that the Rust release contains both Windows packages and that
// latest.yml records the exact SHA-512 digests and sizes for each file.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function verifyRelease(directory, version) {
  const setupName = `PS5-Game-Launcher-Setup-${version}.exe`;
  const zipName = `PS5-Game-Launcher-${version}-win-x64.zip`;
  const latestName = 'latest.yml';
  const setupPath = path.join(directory, setupName);
  const zipPath = path.join(directory, zipName);
  const latestPath = path.join(directory, latestName);

  for (const file of [setupPath, zipPath, latestPath]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new Error(`Missing Rust release output: ${path.basename(file)}`);
    }
  }

  const latest = fs.readFileSync(latestPath, 'utf8');
  if (!latest.includes(`version: ${version}`)) {
    throw new Error('latest.yml has the wrong version.');
  }
  if (!latest.includes(`path: ${setupName}`)) {
    throw new Error('latest.yml does not point to the setup installer.');
  }

  for (const file of [setupPath, zipPath]) {
    const name = path.basename(file);
    const digest = crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
    const size = fs.statSync(file).size;
    const marker = `  - url: ${name}`;
    const start = latest.indexOf(marker);
    if (start < 0) throw new Error(`latest.yml is missing ${name}.`);
    const next = latest.indexOf('\n  - url: ', start + marker.length);
    const end = next < 0 ? latest.indexOf('\npath: ', start) : next;
    const block = latest.slice(start, end < 0 ? latest.length : end);
    if (!block.includes(`sha512: ${digest}`)) {
      throw new Error(`latest.yml SHA-512 does not match ${name}.`);
    }
    if (!block.includes(`size: ${size}`)) {
      throw new Error(`latest.yml size does not match ${name}.`);
    }
  }

  return { setupName, zipName, latestName };
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const version = require(path.join(root, 'package.json')).version;
  const files = verifyRelease(path.join(root, 'dist', 'rust'), version);
  console.log('Rust release verified:');
  for (const name of [files.setupName, files.zipName, files.latestName]) {
    const size = fs.statSync(path.join(root, 'dist', 'rust', name)).size;
    console.log(`  ${name} (${size.toLocaleString('en-US')} bytes)`);
  }
}

module.exports = { verifyRelease };
