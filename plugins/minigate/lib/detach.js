'use strict';

// Starts a process that outlives whoever started it (here: Claude Code's
// SessionStart hook), with stdout and stderr appended to `logFile`.
const fs = require('node:fs');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { openLog, rotateLog } = require('./log-file.js');

function spawnDetached(command, args, { logFile, env = process.env }) {
  if (process.platform === 'win32') {
    rotateLog(logFile);
    return spawnWindowsDetached(command, args, { logFile, env });
  }
  const out = openLog(logFile);
  try {
    // Not the hook's cwd: a long-lived process should not hold a project folder.
    const child = spawn(command, args, { detached: true, stdio: ['ignore', out, out], env, cwd: os.homedir(), windowsHide: true });
    child.once('error', (error) => fs.appendFileSync(logFile, `launch error: ${error.message}\n`));
    child.unref();
  } finally {
    fs.closeSync(out);
  }
}

// On Windows `detached: true` does not leave the hook's Job Object, which
// Claude Code kills with the hook. WMI creates the process outside it; WMI
// cannot redirect output, so it starts this file, which spawns the real
// command with the log attached.
const WMI_CREATE = `
$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; EnvironmentVariables = [string[]]$p.environment }
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = [string]$p.commandLine; CurrentDirectory = [string]$p.cwd; ProcessStartupInformation = $startup }
if ($r.ReturnValue -ne 0) { throw "Win32_Process.Create returned $($r.ReturnValue)" }
`;

function spawnWindowsDetached(command, args, { logFile, env }) {
  const launch = Buffer.from(JSON.stringify({ command, args, logFile })).toString('base64');
  const input = Buffer.from(JSON.stringify({
    commandLine: [process.execPath, __filename, launch].map(quoteWindowsArgument).join(' '),
    cwd: os.homedir(),
    environment: Object.entries(env).filter(([, value]) => value != null).map(([key, value]) => `${key}=${value}`),
  })).toString('base64');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WMI_CREATE], {
    input, encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`could not start a detached process: ${result.error?.message || result.stderr.trim()}`);
  }
}

function quoteWindowsArgument(value) {
  return '"' + String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"';
}

if (require.main === module) {
  const { command, args, logFile } = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
  const out = fs.openSync(logFile, 'a');
  const child = spawn(command, args, { detached: true, stdio: ['ignore', out, out], env: process.env, windowsHide: true });
  child.once('error', (error) => fs.appendFileSync(logFile, `launch error: ${error.message}\n`));
  child.unref();
  fs.closeSync(out);
}

module.exports = { spawnDetached };
