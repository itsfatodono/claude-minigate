'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ensureProxyInstalled } = require('../lib/proxy-installer.js');
const { startFakeRelease, tarGz, sha256 } = require('./support/fake-release.js');

const ASSET = 'claude-code-proxy-darwin-arm64.tar.gz';
const BINARY = '#!/bin/sh\necho fake proxy\n';

async function setup(t, assets, sha) {
  const server = await startFakeRelease(assets);
  t.after(server.close);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minigate-proxy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const install = (overrides = {}) => ensureProxyInstalled({
    dir,
    releaseUrl: server.url,
    release: { version: '9.9.9', sha256: sha },
    platform: 'darwin',
    arch: 'arm64',
    ...overrides,
  });
  return { server, dir, install };
}

test('installs the release asset for the current OS and arch once its checksum matches', async (t) => {
  const archive = tarGz('claude-code-proxy', BINARY);
  const { server, dir, install } = await setup(t, { [ASSET]: archive }, { [ASSET]: sha256(archive) });

  const binary = await install();

  assert.equal(binary, path.join(dir, '9.9.9', 'claude-code-proxy'));
  assert.equal(fs.readFileSync(binary, 'utf8'), BINARY);
  if (process.platform !== 'win32') assert.equal(fs.statSync(binary).mode & 0o111, 0o111);
  assert.deepEqual(server.requests, [`/${ASSET}`]);
});

test('refuses an archive whose checksum does not match the pinned one and installs nothing', async (t) => {
  const archive = tarGz('claude-code-proxy', BINARY);
  const { dir, install } = await setup(t, { [ASSET]: archive }, { [ASSET]: sha256(Buffer.from('something else')) });

  await assert.rejects(install(), /checksum mismatch for claude-code-proxy-darwin-arm64\.tar\.gz/);

  assert.deepEqual(fs.readdirSync(dir), []);
});

test('an installed pinned version is used without downloading again', async (t) => {
  const archive = tarGz('claude-code-proxy', BINARY);
  const { server, install } = await setup(t, { [ASSET]: archive }, { [ASSET]: sha256(archive) });
  const first = await install();

  const second = await install();

  assert.equal(second, first);
  assert.equal(server.requests.length, 1);
});

test('installing a new pinned version removes the old one', async (t) => {
  const archive = tarGz('claude-code-proxy', BINARY);
  const { dir, install } = await setup(t, { [ASSET]: archive }, { [ASSET]: sha256(archive) });
  await install();

  await install({ release: { version: '10.0.0', sha256: { [ASSET]: sha256(archive) } } });

  assert.deepEqual(fs.readdirSync(dir), ['10.0.0']);
});

test('an install leaves another install\'s staging alone and clears staging left long ago', async (t) => {
  const archive = tarGz('claude-code-proxy', BINARY);
  const { dir, install } = await setup(t, { [ASSET]: archive }, { [ASSET]: sha256(archive) });
  fs.mkdirSync(path.join(dir, '.staging-running'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.staging-abandoned'));
  const longAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  fs.utimesSync(path.join(dir, '.staging-abandoned'), longAgo, longAgo);

  await install();

  assert.deepEqual(fs.readdirSync(dir).sort(), ['.staging-running', '9.9.9']);
});

test('asks for the release asset named after the OS and arch', async (t) => {
  const { server, install } = await setup(t, {}, {
    'claude-code-proxy-windows-amd64.zip': 'a'.repeat(64),
    'claude-code-proxy-linux-arm64.tar.gz': 'a'.repeat(64),
  });

  await assert.rejects(install({ platform: 'win32', arch: 'x64' }), /HTTP 404/);
  await assert.rejects(install({ platform: 'linux', arch: 'arm64' }), /HTTP 404/);

  assert.deepEqual(server.requests, ['/claude-code-proxy-windows-amd64.zip', '/claude-code-proxy-linux-arm64.tar.gz']);
});

test('an OS or arch the proxy has no release for is refused by name', async (t) => {
  const { install } = await setup(t, {}, {});

  await assert.rejects(install({ platform: 'freebsd', arch: 'x64' }), /no release for freebsd\/x64/);
});
