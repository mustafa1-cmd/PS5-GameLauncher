// Verified Windows builds of experimental PS5 projects.
// Only official GitHub Releases are used; archives must publish a SHA-256 digest.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const PROJECTS = Object.freeze([
  {
    id: 'kytyps5',
    name: 'KytyPS5',
    repo: 'KytyPS5/KytyPS5',
    asset: (name) => /Windows-x64\.zip$/i.test(name),
    summary: 'Open-source PS5 translation layer. Early-stage compatibility; Windows builds are published as ZIP archives.',
  },
  {
    id: 'sharpemu',
    name: 'SharpEmu',
    repo: 'sharpemu/sharpemu',
    asset: (name) => /win-x64\.zip$/i.test(name),
    summary: 'Experimental PS5 emulator for Windows x64. Requires a Vulkan-capable GPU and current drivers.',
  },
  {
    id: 'ps5pcem',
    name: 'PS5PCEM',
    repo: 'iStark/PS5PCEM',
    asset: (name) => /windows-x64-portable\.zip$/i.test(name),
    summary: 'Experimental PS5 emulator for Windows x64. Portable build; hardware requirements are listed by the project.',
  },
]);

function projectOf(id) {
  return PROJECTS.find((p) => p.id === String(id));
}

function safeReleaseTag(tag) {
  return typeof tag === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(tag);
}

// Do not mark an extracted archive as installed unless it contains a Windows
// executable. Directory entries and symlinks are never followed as executables.
async function hasWindowsExecutable(directory) {
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop();
    const entries = await fs.promises.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && /\.exe$/i.test(entry.name)) return true;
      if (entry.isDirectory()) pending.push(path.join(current, entry.name));
    }
  }
  return false;
}

function selectWindowsAsset(release, id) {
  const project = projectOf(id);
  if (!project) throw new Error('Unknown PS5 emulator project.');
  const assets = Array.isArray(release && release.assets) ? release.assets : [];
  const asset = assets.find((item) => project.asset(String(item.name || '')));
  if (!asset) throw new Error('No official Windows x64 archive was attached to ' + project.name + "'s latest release.");
  const officialReleasePrefix = 'https://github.com/' + project.repo + '/releases/download/';
  if (!String(asset.browser_download_url || '').startsWith(officialReleasePrefix)) {
    throw new Error('The release asset is not hosted in this project’s official GitHub Releases.');
  }
  const digest = String(asset.digest || '');
  if (!/^sha256:[a-f0-9]{64}$/i.test(digest)) {
    throw new Error('This release has no valid SHA-256 digest. The launcher will not install an unverified archive.');
  }
  return {
    name: String(asset.name),
    url: String(asset.browser_download_url),
    size: Number(asset.size) || 0,
    digest: digest.slice('sha256:'.length).toLowerCase(),
  };
}

const psQuote = (value) => "'" + String(value).replace(/'/g, "''") + "'";

class Ps5EmulatorManager {
  constructor({ app, shell, send, dataDir }) {
    this.app = app;
    this.shell = shell;
    this.send = send;
    this.dataDir = dataDir || path.join(app.getPath('userData'), 'PS5Emulators');
    this.cache = new Map();
  }

  project(id) {
    const p = projectOf(id);
    if (!p) throw new Error('Unknown PS5 emulator project.');
    return p;
  }

  async fetchLatest(project) {
    const cached = this.cache.get(project.id);
    if (cached && Date.now() - cached.time < 5 * 60 * 1000) return cached.release;
    const response = await fetch('https://api.github.com/repos/' + project.repo + '/releases/latest', {
      headers: { 'User-Agent': 'PS5-Game-Launcher', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 403 || response.status === 429) throw new Error('GitHub rate limit reached. Try again later.');
    if (!response.ok) throw new Error('GitHub release lookup failed (' + response.status + ').');
    const release = await response.json();
    if (!release || release.draft || !safeReleaseTag(release.tag_name)) {
      throw new Error('The latest ' + project.name + ' release is not installable.');
    }
    this.cache.set(project.id, { time: Date.now(), release });
    return release;
  }

  async installed(project) {
    const base = path.join(this.dataDir, project.id);
    const manifestFile = path.join(base, 'current.json');
    try {
      const manifest = JSON.parse(await fs.promises.readFile(manifestFile, 'utf8'));
      if (!safeReleaseTag(manifest.tag)) return null;
      const dir = path.join(base, manifest.tag);
      const stat = await fs.promises.stat(dir);
      return stat.isDirectory() ? { version: manifest.tag, dir } : null;
    } catch {
      return null;
    }
  }

  async state() {
    const projects = await Promise.all(PROJECTS.map(async (project) => {
      const installedPromise = this.installed(project);
      try {
        const release = await this.fetchLatest(project);
        const asset = selectWindowsAsset(release, project.id);
        const installed = await installedPromise;
        return {
          id: project.id,
          name: project.name,
          summary: project.summary,
          latestVersion: release.tag_name,
          releaseUrl: release.html_url,
          publishedAt: release.published_at || null,
          size: asset.size,
          installedVersion: installed && installed.version,
          installedDir: installed && installed.dir,
          installed: !!installed,
          updateAvailable: !!installed && installed.version !== release.tag_name,
        };
      } catch (error) {
        const installed = await installedPromise;
        return {
          id: project.id,
          name: project.name,
          summary: project.summary,
          latestVersion: null,
          releaseUrl: 'https://github.com/' + project.repo + '/releases',
          installedVersion: installed && installed.version,
          installedDir: installed && installed.dir,
          installed: !!installed,
          updateAvailable: false,
          error: String(error.message || error),
        };
      }
    }));
    return { projects };
  }

  progress(id, phase, progress = null, message = '') {
    this.send('ps5emu:progress', { id, phase, progress, message });
  }

  async downloadVerified(project, asset, destination) {
    const response = await fetch(asset.url, {
      headers: { 'User-Agent': 'PS5-Game-Launcher' },
      signal: AbortSignal.timeout(30 * 60 * 1000),
    });
    if (!response.ok || !response.body) throw new Error('Download failed (' + response.status + ').');
    const total = Number(response.headers.get('content-length')) || asset.size || 0;
    const hash = crypto.createHash('sha256');
    const output = fs.createWriteStream(destination, { flags: 'w' });
    let downloaded = 0;
    let lastSent = 0;
    try {
      for await (const chunk of response.body) {
        hash.update(chunk);
        if (!output.write(Buffer.from(chunk))) {
          await new Promise((resolve, reject) => {
            output.once('drain', resolve);
            output.once('error', reject);
          });
        }
        downloaded += chunk.length;
        const progress = total ? Math.min(1, downloaded / total) : null;
        if (progress !== null && progress - lastSent >= 0.01) {
          lastSent = progress;
          this.progress(project.id, 'downloading', progress, Math.round(progress * 100) + '%');
        }
      }
      await new Promise((resolve, reject) => {
        output.once('error', reject);
        output.end(resolve);
      });
    } catch (error) {
      output.destroy();
      throw error;
    }
    const actual = hash.digest('hex');
    if (actual !== asset.digest) {
      await fs.promises.rm(destination, { force: true });
      throw new Error('SHA-256 verification failed. The archive was deleted and was not installed.');
    }
  }

  async extractArchive(archive, destination) {
    const powershell = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );
    const command = 'Expand-Archive -LiteralPath ' + psQuote(archive) + ' -DestinationPath ' + psQuote(destination) + ' -Force';
    await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
      windowsHide: true,
      timeout: 15 * 60 * 1000,
      maxBuffer: 8 * 1024 * 1024,
    });
  }

  async install(id) {
    const project = this.project(id);
    const release = await this.fetchLatest(project);
    const asset = selectWindowsAsset(release, project.id);
    const tag = String(release.tag_name);
    if (!safeReleaseTag(tag)) throw new Error('The release tag contains unsafe characters.');

    const base = path.join(this.dataDir, project.id);
    const destination = path.join(base, tag);
    const existing = await fs.promises.stat(destination).catch(() => null);
    if (existing && existing.isDirectory()) {
      if (await hasWindowsExecutable(destination)) {
        await fs.promises.writeFile(path.join(base, 'current.json'), JSON.stringify({ tag }, null, 2));
        return { id, name: project.name, version: tag, dir: destination, alreadyInstalled: true };
      }
      // A previous interrupted or invalid install must not be treated as ready.
      await fs.promises.rm(destination, { recursive: true, force: true });
    }

    await fs.promises.mkdir(base, { recursive: true });
    const tempRoot = path.join(this.app.getPath('temp'), 'PS5GameLauncher-Emulators');
    const archive = path.join(tempRoot, project.id + '-' + tag + '.zip');
    const stage = path.join(tempRoot, 'extract-' + project.id + '-' + tag);
    await fs.promises.mkdir(tempRoot, { recursive: true });
    await fs.promises.rm(stage, { recursive: true, force: true });

    try {
      this.progress(id, 'downloading', 0, 'Downloading official release…');
      await this.downloadVerified(project, asset, archive);
      this.progress(id, 'verifying', 1, 'SHA-256 verified');
      await fs.promises.mkdir(stage, { recursive: true });
      this.progress(id, 'extracting', null, 'Extracting archive…');
      await this.extractArchive(archive, stage);
      const entries = await fs.promises.readdir(stage);
      if (!entries.length) throw new Error('The release archive was empty.');
      if (!(await hasWindowsExecutable(stage))) {
        throw new Error('The release archive contains no Windows executable. It was not installed.');
      }
      await fs.promises.rm(destination, { recursive: true, force: true });
      await fs.promises.rename(stage, destination);
      const manifestTmp = path.join(base, 'current.tmp');
      const manifestPath = path.join(base, 'current.json');
      await fs.promises.writeFile(manifestTmp, JSON.stringify({ tag, installedAt: new Date().toISOString() }, null, 2));
      await fs.promises.rm(manifestPath, { force: true });
      await fs.promises.rename(manifestTmp, manifestPath);
      this.progress(id, 'complete', 1, 'Installation complete');
      return { id, name: project.name, version: tag, dir: destination, alreadyInstalled: false };
    } catch (error) {
      this.progress(id, 'error', null, String(error.message || error));
      await fs.promises.rm(stage, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      await fs.promises.rm(archive, { force: true }).catch(() => {});
    }
  }

  async launch(id, executable, gamePath = null) {
    const project = this.project(id);
    const installed = await this.installed(project);
    if (!installed) throw new Error(project.name + ' is not installed.');
    const root = await fs.promises.realpath(installed.dir);
    const exe = await fs.promises.realpath(String(executable || '')).catch(() => null);
    if (!exe || !exe.toLowerCase().endsWith('.exe')) throw new Error('Choose a valid Windows executable.');
    const relative = path.relative(root, exe);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('The selected program must be inside this emulator installation folder.');
    const stat = await fs.promises.stat(exe);
    if (!stat.isFile()) throw new Error('The selected program is not a file.');

    const args = [];
    if (project.id === 'sharpemu') {
      const game = await fs.promises.realpath(String(gamePath || '')).catch(() => null);
      if (!game) throw new Error('Choose a PS5 game file you are legally entitled to use.');
      const gameExt = path.extname(game).toLowerCase();
      if (!['.bin', '.pkg', '.exfat', '.zar'].includes(gameExt)) {
        throw new Error('SharpEmu accepts eboot.bin, .pkg, .exfat or .zar files.');
      }
      if (!(await fs.promises.stat(game)).isFile()) throw new Error('The selected PS5 game path is not a file.');
      args.push(game, '--log-to-file');
    }
    const child = require('child_process').spawn(exe, args, {
      cwd: path.dirname(exe),
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    return { id, executable: exe, game: gamePath || null, started: true };
  }

  async openFolder(id) {
    const project = this.project(id);
    const installed = await this.installed(project);
    const target = installed ? installed.dir : path.join(this.dataDir, project.id);
    await fs.promises.mkdir(target, { recursive: true });
    return this.shell.openPath(target);
  }
}

module.exports = { PROJECTS, Ps5EmulatorManager, safeReleaseTag, selectWindowsAsset, hasWindowsExecutable };
