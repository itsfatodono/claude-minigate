'use strict';

// Installs the claude-code-proxy release pinned to this minigate release.
// The checksums are pinned here too, not read from the release, so a
// replaced release asset is refused rather than trusted.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PINNED_PROXY = Object.freeze({
  version: '0.1.49',
  sha256: Object.freeze({
    'claude-code-proxy-darwin-arm64.tar.gz': '1ec7a82ec278dce256175dd41b452faea380e71c607e376a4a7b7fb54ad046f7',
    'claude-code-proxy-darwin-amd64.tar.gz': '73101764d26859de4773d50b9cf0dc34e79a14172f97bb24f111f58db8253653',
    'claude-code-proxy-linux-amd64.tar.gz': 'fe2d7c8f15daa0b07e38135e33db2da4fc3914f5f72f55a2df9ed69f9d6a7622',
    'claude-code-proxy-linux-arm64.tar.gz': 'd5dd080c13eec691b8b1fd028bcb642dcc0dc7fe89268244e63466b413f057e0',
    'claude-code-proxy-windows-amd64.zip': '9976230e5bcec30aed19543272ec8b480311e751fb0d77a3b289fc8b705f6e8e',
    'claude-code-proxy-windows-arm64.zip': '1a5649c8a32296198ec9975f65ad22c9e07617da96c77629180ec9891b37433d',
  }),
});

const OS_NAMES = { darwin: 'darwin', linux: 'linux', win32: 'windows' };
const ARCH_NAMES = { arm64: 'arm64', x64: 'amd64' };
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const STAGING_PREFIX = '.staging-';
const ABANDONED_STAGING_MS = 60 * 60 * 1000;

function releaseDownloadUrl(version) {
  return `https://github.com/raine/claude-code-proxy/releases/download/v${version}`;
}

// Resolves to the installed binary's path. Each version gets its own folder,
// so a binary already in place is the right one and nothing is downloaded.
async function ensureProxyInstalled({
  dir,
  release = PINNED_PROXY,
  releaseUrl = releaseDownloadUrl(release.version),
  platform = process.platform,
  arch = process.arch,
}) {
  const { asset, binaryName } = assetFor(platform, arch);
  const versionDir = path.join(dir, release.version);
  const binary = path.join(versionDir, binaryName);
  if (fs.existsSync(binary)) return binary;

  const expected = release.sha256[asset];
  if (!expected) throw new Error(`no pinned checksum for ${asset} in claude-code-proxy ${release.version}`);
  const archive = await download(`${releaseUrl}/${asset}`);
  const actual = crypto.createHash('sha256').update(archive).digest('hex');
  if (actual !== expected) {
    throw new Error(`checksum mismatch for ${asset}: expected ${expected}, got ${actual}; not installing`);
  }

  fs.mkdirSync(dir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(dir, STAGING_PREFIX));
  try {
    const archiveFile = path.join(staging, asset);
    fs.writeFileSync(archiveFile, archive);
    await extract(archiveFile, staging, platform);
    const extracted = path.join(staging, binaryName);
    if (!fs.existsSync(extracted)) throw new Error(`${asset} does not contain ${binaryName}`);
    fs.chmodSync(extracted, 0o755);
    fs.mkdirSync(versionDir, { recursive: true });
    // Same filesystem as the final path, so the binary appears whole or not at all.
    fs.renameSync(extracted, binary);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  removeOtherVersions(dir, release.version);
  return binary;
}

function assetFor(platform, arch) {
  const osName = OS_NAMES[platform];
  const archName = ARCH_NAMES[arch];
  if (!osName || !archName) throw new Error(`claude-code-proxy has no release for ${platform}/${arch}`);
  const windows = osName === 'windows';
  return {
    asset: `claude-code-proxy-${osName}-${archName}.${windows ? 'zip' : 'tar.gz'}`,
    binaryName: windows ? 'claude-code-proxy.exe' : 'claude-code-proxy',
  };
}

async function download(url) {
  let res;
  try {
    res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`could not download ${url}: ${error.cause?.code || error.message}`);
  }
  if (!res.ok) throw new Error(`could not download ${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// bsdtar reads both .tar.gz and .zip; Windows ships it as System32\tar.exe,
// which a Git-for-Windows GNU tar earlier on PATH would otherwise shadow.
function extract(archiveFile, into, platform) {
  const tar = platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xf', archiveFile, '-C', into], { windowsHide: true }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`could not extract ${path.basename(archiveFile)}: ${stderr.trim() || error.message}`));
      else resolve();
    });
  });
}

// The folder is minigate's alone, so older versions go. A staging folder may
// be another process's install in progress; only one older than any install takes is abandoned.
function removeOtherVersions(dir, keep) {
  for (const name of fs.readdirSync(dir)) {
    if (name === keep) continue;
    const entry = path.join(dir, name);
    if (name.startsWith(STAGING_PREFIX) && Date.now() - fs.statSync(entry).mtimeMs < ABANDONED_STAGING_MS) continue;
    fs.rmSync(entry, { recursive: true, force: true });
  }
}

module.exports = { PINNED_PROXY, ensureProxyInstalled };
