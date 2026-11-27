'use strict';

// Which code a gateway runs (ADR 0005): the plugin's version, and a hash of
// the files `minigate serve` can load, which changes even when the version does not.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN_ROOT = path.join(__dirname, '..');
const CODE_DIRS = ['bin', 'lib', '.claude-plugin'];
const CODE_FILE = /\.(js|json)$/;

function codeIdentity(root = PLUGIN_ROOT) {
  const hash = crypto.createHash('sha256');
  for (const file of CODE_DIRS.flatMap((dir) => codeFilesUnder(root, dir)).sort()) {
    const content = fs.readFileSync(path.join(root, file));
    hash.update(`${file}\0${content.length}\0`).update(content);
  }
  const { version } = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  return { version, hash: hash.digest('hex') };
}

function codeFilesUnder(root, dir) {
  return fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && CODE_FILE.test(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
}

// A session that runs older code than the gateway leaves it alone: after an
// update, a session still open from before would otherwise put the old code back.
// A gateway that names no code identity predates them and is older.
function supersedes(ours, running) {
  if (!isIdentity(running)) return true;
  const order = compareVersions(ours.version, running.version);
  return order > 0 || (order === 0 && ours.hash !== running.hash);
}

function isIdentity(value) {
  return typeof value?.version === 'string' && typeof value.hash === 'string';
}

// Plugin versions are plain x.y.z; anything after a part's digits is ignored.
function compareVersions(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map((part) => parseInt(part, 10) || 0));
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

module.exports = { codeIdentity, supersedes, CODE_DIRS };
