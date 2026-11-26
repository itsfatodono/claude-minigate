'use strict';

// A stand-in for the proxy's GitHub release: serves release assets from
// memory on an ephemeral port and records which paths were asked for.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function startFakeRelease(assets) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const body = assets[req.url.replace(/^\//, '')];
    if (!body) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

// A .tar.gz holding one file at its top level, the way the proxy's release archives do.
function tarGz(fileName, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-archive-'));
  try {
    fs.writeFileSync(path.join(dir, fileName), content, { mode: 0o644 });
    execFileSync('tar', ['-czf', path.join(dir, 'out.tar.gz'), '-C', dir, fileName]);
    return fs.readFileSync(path.join(dir, 'out.tar.gz'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

module.exports = { startFakeRelease, tarGz, sha256 };
