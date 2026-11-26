'use strict';

// Stands in for the `claude-code-proxy` binary: `node fake-proxy-cli.js
// <auth file> <provider> auth <action>`, appending each call to
// `<auth file>.calls`. The auth file maps a provider to the exit code of its
// `auth status` (1, "Not authenticated", when it gives none).
// - `status` exits with that code.
// - `device` and `login` simulate the flow: they print a styled heading
//   (SGR and OSC sequences, a tab, CRLF) as a terminal program would, a URL
//   and a code, write NO_COLOR and TERM to `<auth file>.env`, then record the
//   provider as logged in (0); a provider whose code is 2
//   fails the flow instead, exit 2 with the reason on stderr, and one whose
//   code is 3 waits for the user forever, its pid in `<auth file>.waiting`.
// - `logout` records the provider as logged out (1); with code 2 it fails, exit 1.
const fs = require('node:fs');

const [authFile, ...args] = process.argv.slice(2);
fs.appendFileSync(`${authFile}.calls`, `${args.join(' ')}\n`);
const [provider, group, action] = args;
let codes = {};
try { codes = JSON.parse(fs.readFileSync(authFile, 'utf8')); } catch {}
const code = codes[provider] ?? 1;
const record = (next) => fs.writeFileSync(authFile, JSON.stringify({ ...codes, [provider]: next }));

if (group === 'auth' && action === 'status') {
  console.log(code === 0 ? 'Authenticated: true' : code === 1 ? 'Not authenticated' : 'Keychain lookup failed');
  process.exit(code);
}
if (group === 'auth' && (action === 'device' || action === 'login')) {
  fs.writeFileSync(`${authFile}.env`, JSON.stringify({ NO_COLOR: process.env.NO_COLOR ?? null, TERM: process.env.TERM ?? null }));
  process.stdout.write(`\x1b]0;${provider} login\x07\x1b[1;36mSign in to ${provider}\x1b[0m\tnow\r\n`);
  console.log(`Visit: https://auth.example.test/${provider}/device`);
  console.log('Enter code: FAKE-12345');
  if (code === 2) {
    console.error(`${provider}: device authorization expired`);
    process.exit(2);
  }
  if (code === 3) {
    fs.writeFileSync(`${authFile}.waiting`, String(process.pid));
    setInterval(() => {}, 1000);
    return;
  }
  record(0);
  console.log('Logged in');
  process.exit(0);
}
if (group === 'auth' && action === 'logout') {
  if (code === 2) {
    console.error(`${provider}: cannot remove the credential`);
    process.exit(1);
  }
  record(1);
  console.log('Logged out');
  process.exit(0);
}
console.error(`fake claude-code-proxy: unsupported command ${args.join(' ')}`);
process.exit(2);
