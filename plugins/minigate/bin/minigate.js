#!/usr/bin/env node
'use strict';

const { loadConfig } = require('../lib/config.js');
const { startRouter } = require('../lib/router.js');
const { createProxySupervisor } = require('../lib/proxy-supervisor.js');
const { ensureProxyInstalled } = require('../lib/proxy-installer.js');
const { ensureGatewayRunning, applyGatewayState, restartProxy } = require('../lib/gateway-start.js');
const { createProviderAuth, readProxyKeys } = require('../lib/provider-auth.js');
const { reconcileState } = require('../lib/reconciler.js');
const { readPaneView, setModelSelected, saveProviderKey, logoutProvider, setProviderEnabled, logIn } = require('../lib/pane-commands.js');
const { isProvider } = require('../lib/providers.js');
const { isTurnedOff } = require('../lib/state.js');
const { turnOff, turnOn } = require('../lib/power.js');
const { spawnDetached } = require('../lib/detach.js');
const { createPlainTextFilter } = require('../lib/plain-text.js');

// One install shared by every caller; a failed one is tried again.
function proxyCommandFor(config) {
  let installing = null;
  return async () => {
    installing ??= ensureProxyInstalled({ dir: config.proxyDir, releaseUrl: config.proxyReleaseUrl })
      .catch((error) => { installing = null; throw error; });
    return [await installing];
  };
}

async function serve() {
  const config = loadConfig();
  const proxyCommand = proxyCommandFor(config);
  const proxy = createProxySupervisor({
    command: proxyCommand,
    port: config.proxyPort,
    launch: () => readProxyKeys(config.keysDir),
    logFile: config.proxyLogFile,
    pidFile: config.proxyPidFile,
  });
  // The router binds first: a second gateway fails here, before it starts a proxy.
  const router = await startRouter({
    port: config.routerPort,
    anthropicUpstream: config.anthropicUpstream,
    proxyCommand,
    stateFile: config.stateFile,
    learnedFile: config.learnedFile,
    routeLog: { file: config.routeLogFile },
    providerModels: { opencodeModelsUrl: config.opencodeModelsUrl, grokModelsCache: config.grokModelsCache },
    proxy,
    relayIdleMs: config.relayIdleMs,
    onIdleExit: () => proxy.stop().finally(() => process.exit(0)),
  });
  console.log(`minigate router listening on 127.0.0.1:${router.port} (anthropic ${config.anthropicUpstream})`);
  stopProxyOnExit(proxy);
  // On, the proxy starts now so it is warm for the first request; a failure here is retried by that request.
  router.applyState().then(
    ({ turnedOff, proxy: url }) => console.log(turnedOff ? 'minigate is turned off: relaying Claude models only' : `minigate proxy listening on ${url}`),
    (error) => console.error(`minigate: could not start the proxy: ${error.message}`),
  );
}

function stopProxyOnExit(proxy) {
  // stop() kills the child synchronously, so it also works from 'exit'.
  process.once('exit', () => proxy.stop());
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.once(signal, () => proxy.stop().finally(() => process.exit(0)));
  }
}

// A turned-off minigate is started only by turning it back on in the pane;
// a gateway still relaying for older sessions is left as it is.
async function start() {
  const config = loadConfig();
  if (await isTurnedOff(config.stateFile)) return;
  const state = await startGateway(config);
  if (state === 'started') console.log(`minigate started on 127.0.0.1:${config.routerPort}`);
  // Detached, so the session does not wait for the proxy; it also re-detects pins after a Claude Code update.
  spawnDetached(process.execPath, [__filename, 'reconcile'], { logFile: config.gatewayLogFile });
}

function startGateway(config) {
  return ensureGatewayRunning({
    routerPort: config.routerPort,
    serveCommand: [process.execPath, __filename, 'serve'],
    logFile: config.gatewayLogFile,
  });
}

// What turn-off, turn-on, a key change and Logout ask of the gateway: start() also runs one that is not running.
function gatewayProcesses(config) {
  return {
    start: async () => {
      await startGateway(config);
      await applyGatewayState({ routerPort: config.routerPort });
    },
    apply: () => applyGatewayState({ routerPort: config.routerPort }),
    restartProxy: () => restartProxy({ routerPort: config.routerPort }),
  };
}

// What the Reconciler reads and writes, with the Catalog read from the running gateway's proxy.
function reconcileInputs(config, command) {
  if (config.routerPort === 0 || config.proxyPort === 0) throw new Error(`\`minigate ${command}\` needs fixed router and proxy ports, not 0`);
  return {
    stateFile: config.stateFile,
    auth: createProviderAuth({ proxyCommand: proxyCommandFor(config), keysDir: config.keysDir }),
    proxyUrl: `http://127.0.0.1:${config.proxyPort}`,
    claudeDir: config.claudeDir,
    routerUrl: `http://127.0.0.1:${config.routerPort}`,
    pinsFile: config.pinsFile,
    claudeCommand: [config.claudeBin],
  };
}

// Waits until the gateway's proxy answers, since the Catalog comes from it.
async function reconcile() {
  const config = loadConfig();
  await applyGatewayState({ routerPort: config.routerPort });
  const result = await reconcileState(reconcileInputs(config, 'reconcile'));
  const { written, removed, foreign, nameTaken } = result.agents;
  console.log(`minigate: agents ${written.length} written, ${removed.length} removed; discovery cache ${result.discovery}; settings ${result.settings}`);
  for (const file of foreign) console.log(`minigate: left ${file} alone: it is not a minigate agent`);
  for (const { name, file } of nameTaken) console.log(`minigate: wrote no agent ${name}: the name is taken by ${file}`);
}

// The /minigate pane's commands: one JSON value on stdout, or exit 1 with the
// reason on stderr; `login` streams its flow instead. `args` are the
// arguments each takes; a `<provider>` must be one minigate knows. A key
// comes on stdin, never as an argument, which any process could read.
const PANE_COMMANDS = {
  view: { args: [], run: ({ inputs }) => readPaneView(inputs()) },
  select: { args: ['<provider>', '<native model id>'], run: ({ inputs }, provider, nativeModel) => setModelSelected({ ...inputs(), provider, nativeModel, selected: true }) },
  deselect: { args: ['<provider>', '<native model id>'], run: ({ inputs }, provider, nativeModel) => setModelSelected({ ...inputs(), provider, nativeModel, selected: false }) },
  login: { args: ['<provider>'], streams: true, run: ({ config }, provider) => paneLogin(config, provider) },
  logout: { args: ['<provider>'], run: ({ inputs, gateway }, provider) => logoutProvider({ ...inputs(), gateway, provider }) },
  enable: { args: ['<provider>'], run: ({ inputs }, provider) => setProviderEnabled({ ...inputs(), provider, enabled: true }) },
  disable: { args: ['<provider>'], run: ({ inputs }, provider) => setProviderEnabled({ ...inputs(), provider, enabled: false }) },
  key: { args: ['<provider>'], stdin: 'the key', run: async ({ inputs, gateway }, provider) => saveProviderKey({ ...inputs(), gateway, provider, key: await readStdin() }) },
  'turn-off': { args: [], run: ({ inputs, gateway }) => turnOff({ ...inputs(), gateway }) },
  'turn-on': { args: [], run: ({ inputs, gateway }) => turnOn({ ...inputs(), gateway }) },
};

const USAGE = `usage: ${[
  'minigate serve',
  'minigate start',
  'minigate reconcile',
  ...Object.entries(PANE_COMMANDS).map(([name, { args, stdin }]) => [`minigate pane ${name}`, ...args, ...(stdin ? [`(${stdin} on stdin)`] : [])].join(' ')),
].join(' | ')}`;

// A signal to `pane login` stops the flow too; it exits 0 once logged in.
async function paneLogin(config, provider) {
  const auth = createProviderAuth({ proxyCommand: proxyCommandFor(config), keysDir: config.keysDir });
  const stop = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => stop.abort());
  const [stdout, stderr] = [process.stdout, process.stderr].map((stream) => {
    const plain = createPlainTextFilter();
    plain.pipe(stream);
    return plain;
  });
  try {
    await logIn({ auth, provider, stdout, stderr, signal: stop.signal });
  } finally {
    await Promise.all([stdout, stderr].map((plain) => new Promise((resolve) => plain.end(resolve))));
  }
}

async function pane() {
  const [name, ...args] = process.argv.slice(3);
  const command = Object.hasOwn(PANE_COMMANDS, name) ? PANE_COMMANDS[name] : null;
  if (!command || args.length !== command.args.length) throw new Error(USAGE);
  command.args.forEach((arg, i) => {
    if (arg === '<provider>' && !isProvider(args[i])) throw new Error(`${args[i]} is not a Provider minigate knows`);
  });
  const config = loadConfig();
  let inputs = null;
  const context = { config, inputs: () => (inputs ??= reconcileInputs(config, `pane ${name}`)), gateway: gatewayProcesses(config) };
  const result = await command.run(context, ...args);
  if (!command.streams) process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const commands = { serve, start, reconcile, pane };

const command = commands[process.argv[2]];
if (!command) {
  console.error(USAGE);
  process.exitCode = 1;
} else {
  command().catch((error) => {
    console.error(`minigate: ${error.message}`);
    process.exitCode = 1;
  });
}
