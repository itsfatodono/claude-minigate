#!/usr/bin/env node
'use strict';

const http = require('node:http');

const server = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const body = req.url === '/healthz' ? { ok: true }
      : req.url === '/v1/models' ? { object: 'list', data: [], has_more: false }
      : { pid: process.pid, argv: process.argv.slice(2), tag: process.env.FAKE_PROXY_TAG ?? null, opencodeKeys: [process.env.CCP_OPENCODE_API_KEY, process.env.OPENCODE_API_KEY].filter((key) => key != null) };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
});
server.listen(Number(process.env.PORT), '127.0.0.1');
server.on('error', (error) => {
  console.error(`fake proxy: ${error.code}`);
  process.exit(1);
});
