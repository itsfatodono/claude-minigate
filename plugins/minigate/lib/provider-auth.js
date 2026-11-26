'use strict';

// Whether a Provider has a credential, and the Login and Logout that change
// it. An OAuth answer from `auth status` is kept until State changes or `ttlMs`
// passes, which bounds how long a Logout made outside the pane goes unnoticed.
const { execFile, execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFileAtomic } = require('./atomic-file.js');
const { PROVIDERS } = require('./providers.js');

const STATUS_TIMEOUT_MS = 15000;
const LOGOUT_TIMEOUT_MS = 30000;
const DEFAULT_TTL_MS = 60000;
// Asks the login flow for plain output; `pane login` still filters what it prints.
const PLAIN_OUTPUT_ENV = { NO_COLOR: '1', TERM: 'dumb' };

// `proxyCommand` resolves to the argv of the proxy binary (plus any leading
// arguments). `keyStatus(provider)` answers for a key-based Provider; by
// default its key file does. The gateway answers from readProxyKeys instead,
// as the running proxy was started with it.
function createProviderAuth({ proxyCommand, keysDir, ttlMs = DEFAULT_TTL_MS, keyStatus = (provider) => keyFileStatus(keysDir, provider) }) {
  // provider -> { answer: Promise, at, stateStamp }; a running check is shared too.
  const known = new Map();

  function oauthStatus(provider, stateStamp) {
    const entry = known.get(provider);
    if (entry && entry.stateStamp === stateStamp && Date.now() - entry.at < ttlMs) return entry.answer;
    const fresh = { at: Date.now(), stateStamp };
    fresh.answer = runStatus(proxyCommand, provider).then((answer) => {
      // An error is not an answer worth keeping.
      if (answer.status === 'error' && known.get(provider) === fresh) known.delete(provider);
      return answer;
    });
    known.set(provider, fresh);
    return fresh.answer;
  }

  const byKind = {
    key: {
      status: (provider) => keyStatus(provider),
      logout: (provider) => fs.promises.rm(path.join(keysDir, provider), { force: true }),
    },
    oauth: {
      status: oauthStatus,
      logout: (provider) => runLogout(proxyCommand, provider),
    },
  };
  const kindOf = (provider) => byKind[PROVIDERS[provider].auth];

  return {
    // Resolves to { status: 'present' | 'absent' } or { status: 'error' | 'unavailable', detail }.
    // `stateStamp` identifies the State the caller read; a different one drops a kept answer.
    status(provider, stateStamp) {
      return kindOf(provider).status(provider, stateStamp);
    },
    // Runs an OAuth Provider's login flow with no TTY and stdin closed, its
    // output piped into `stdout` and `stderr` as it comes, until it ends or
    // `signal` aborts it. Resolves to the flow's exit code (null when killed).
    async login(provider, { stdout, stderr, signal }) {
      const [command, ...leading] = await proxyArgv(proxyCommand);
      return new Promise((resolve, reject) => {
        const child = spawn(command, [...leading, provider, 'auth', PROVIDERS[provider].login], {
          stdio: ['ignore', 'pipe', 'pipe'], signal, windowsHide: true, env: { ...process.env, ...PLAIN_OUTPUT_ENV },
        });
        child.stdout.pipe(stdout, { end: false });
        child.stderr.pipe(stderr, { end: false });
        child.once('error', (error) => {
          if (error.name !== 'AbortError') reject(new Error(`could not run claude-code-proxy: ${error.code || error.message}`));
        });
        child.once('close', (code) => {
          known.delete(provider);
          resolve(code);
        });
      });
    },
    // The key is the Login of a key-based Provider. Error messages never carry it.
    saveKey(provider, key) {
      if (PROVIDERS[provider]?.auth !== 'key') throw new Error(`${provider} logs in without a key`);
      const value = key.trim();
      if (!value) throw new Error('the key is empty');
      writeFileAtomic(path.join(ownerOnlyDir(keysDir), provider), value, { mode: 0o600 });
    },
    // Deletes the credential; rejects with the proxy's reason.
    async logout(provider) {
      known.delete(provider);
      await kindOf(provider).logout(provider);
    },
  };
}

async function runLogout(proxyCommand, provider) {
  const [command, ...leading] = await proxyArgv(proxyCommand);
  await new Promise((resolve, reject) => {
    execFile(command, [...leading, provider, 'auth', 'logout'], { timeout: LOGOUT_TIMEOUT_MS, windowsHide: true }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      const reason = stderr.trim() || (error.killed ? `no answer within ${LOGOUT_TIMEOUT_MS / 1000}s` : error.code || error.message);
      reject(new Error(`\`claude-code-proxy ${provider} auth logout\` failed: ${reason}`));
    });
  });
}

async function proxyArgv(proxyCommand) {
  try {
    return await proxyCommand();
  } catch (error) {
    throw new Error(`claude-code-proxy is not available: ${error.message}`);
  }
}

// Created, or narrowed when it exists, so only its owner can list or read
// the keys. On Windows the files inherit the folder's owner-only ACL.
function ownerOnlyDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    execFileSync('icacls', [dir, '/inheritance:r', '/grant:r', `${os.userInfo().username}:(OI)(CI)F`], { windowsHide: true, stdio: 'ignore' });
  } else {
    fs.chmodSync(dir, 0o700);
  }
  return dir;
}

async function runStatus(proxyCommand, provider) {
  let command;
  let leading;
  try {
    [command, ...leading] = await proxyArgv(proxyCommand);
  } catch (error) {
    return { status: 'error', detail: error.message };
  }
  return new Promise((resolve) => {
    // The output is never read: on success it names the account.
    execFile(command, [...leading, provider, 'auth', 'status'], { timeout: STATUS_TIMEOUT_MS, windowsHide: true }, (error) => {
      if (!error) return resolve({ status: 'present' });
      if (error.code === 1) return resolve({ status: 'absent' });
      if (typeof error.code === 'number') return resolve({ status: 'error', detail: `\`claude-code-proxy ${provider} auth status\` exited with ${error.code}` });
      if (error.code === 'ENOENT') return resolve({ status: 'error', detail: `claude-code-proxy is not installed at ${command}` });
      if (error.killed) return resolve({ status: 'error', detail: `\`claude-code-proxy ${provider} auth status\` did not answer within ${STATUS_TIMEOUT_MS / 1000}s` });
      resolve({ status: 'error', detail: `could not run claude-code-proxy: ${error.code || error.message}` });
    });
  });
}

async function keyFileStatus(keysDir, provider) {
  return (await readKeyFile(keysDir, provider)).login;
}

// Resolves to { key, login }: the key (null when there is none) and the login status it gives.
async function readKeyFile(keysDir, provider) {
  try {
    const key = (await fs.promises.readFile(path.join(keysDir, provider), 'utf8')).trim() || null;
    return { key, login: { status: key ? 'present' : 'absent' } };
  } catch (error) {
    if (error.code === 'ENOENT') return { key: null, login: { status: 'absent' } };
    return { key: null, login: { status: 'error', detail: `cannot read the ${provider} key: ${error.code || error.message}` } };
  }
}

// The proxy's launch: `env` holds only the keys in minigate's files, never a fallback variable, and `logins`
// the login status each key-based Provider has with that env.
async function readProxyKeys(keysDir) {
  const env = {};
  const logins = {};
  for (const [provider, { auth, keyEnv }] of Object.entries(PROVIDERS)) {
    if (auth !== 'key') continue;
    const [first, ...fallbacks] = keyEnv;
    const { key, login } = await readKeyFile(keysDir, provider);
    env[first] = key ?? undefined;
    for (const name of fallbacks) env[name] = undefined;
    logins[provider] = login;
  }
  return { env, logins };
}

module.exports = { createProviderAuth, readProxyKeys };
