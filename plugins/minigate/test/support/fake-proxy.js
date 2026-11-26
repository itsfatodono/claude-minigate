#!/usr/bin/env node
'use strict';

// Like the real proxy, it keeps its port for FAKE_PROXY_DRAIN_MS after SIGTERM.
const http = require('node:http');

const server = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const body = req.url === '/healthz' ? { ok: true }
      : req.url === '/v1/models' ? { object: 'list', data: [], has_more: false }
      : { pid: process.pid, argv: process.argv.slice(2), tag: process.env.FAKE_PROXY_TAG ?? null, opencodeKey: process.env.CCP_OPENCODE_API_KEY ?? null };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
});
server.listen(Number(process.env.PORT), '127.0.0.1');
server.on('error', (error) => {
  console.error(`fake proxy: ${error.code}`);
  process.exit(1);
});
process.on('SIGTERM', () => setTimeout(() => process.exit(0), Number(process.env.FAKE_PROXY_DRAIN_MS ?? 0)));
