'use strict';

// One JSONL record per routed request. When the next record would push the
// file past `maxBytes`, the file becomes `<file>.1` (replacing the previous
// one), so at most two files exist.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

function createRouteLog({ file, maxBytes = DEFAULT_MAX_BYTES }) {
  return {
    record(entry) {
      const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n';
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const size = currentSize(file);
        if (size > 0 && size + Buffer.byteLength(line) > maxBytes) fs.renameSync(file, `${file}.1`);
        fs.appendFileSync(file, line, { mode: 0o600 });
      } catch (error) {
        // Logging must never fail a request.
        console.error(`minigate: could not write route log: ${error.code || error.message}`);
      }
    },
  };
}

function currentSize(file) {
  try { return fs.statSync(file).size; } catch { return 0; }
}

module.exports = { createRouteLog };
