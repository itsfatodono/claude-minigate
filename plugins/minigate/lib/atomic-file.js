'use strict';

// Replaces a file in one rename, so a reader (Claude Code at startup, the
// Router reading State) sees the old content or the new, never half of it.
const fs = require('node:fs');
const path = require('node:path');

// Windows refuses to rename over a file another process holds open for a moment.
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS_MS = [20, 60, 140, 300];

// A file that exists keeps its mode, and a symlink stays a link: the file it
// points to is the one replaced. `mode` is for a file created here.
function writeFileAtomic(file, text, { mode } = {}) {
  const target = resolvedTarget(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  const existingMode = modeOf(target);
  fs.writeFileSync(tmp, text, { mode: existingMode ?? mode });
  try {
    if (existingMode != null) fs.chmodSync(tmp, existingMode);
    renameWithRetry(tmp, target);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

function resolvedTarget(file) {
  try {
    return fs.realpathSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return file;
    throw error;
  }
}

function modeOf(file) {
  try {
    return fs.statSync(file).mode & 0o7777;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !RETRY_CODES.has(error.code) || attempt >= RETRY_DELAYS_MS.length) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_DELAYS_MS[attempt]);
    }
  }
}

module.exports = { writeFileAtomic };
