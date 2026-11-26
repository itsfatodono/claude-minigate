'use strict';

// The log of a process minigate starts: past LOG_MAX_BYTES it becomes
// `<file>.1` (replacing the previous one) before the next process appends.
const fs = require('node:fs');
const path = require('node:path');

const LOG_MAX_BYTES = 1024 * 1024;

function rotateLog(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (fs.statSync(file).size > LOG_MAX_BYTES) fs.renameSync(file, `${file}.1`);
  } catch {}
}

// A file descriptor to hand a child as its stdout and stderr; the caller closes it.
function openLog(file) {
  rotateLog(file);
  return fs.openSync(file, 'a', 0o600);
}

module.exports = { rotateLog, openLog };
