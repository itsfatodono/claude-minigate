'use strict';

// Turns terminal output into plain lines for the pane: escape sequences (CSI,
// OSC and the other string sequences) and every control character but the
// newline go; a tab becomes a space. A sequence split across chunks is still
// removed whole.
const { Transform } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');

const ESC = '\x1b';
const STRING_INTRODUCERS = new Set([']', 'P', 'X', '^', '_']);
const C1_STRING_INTRODUCERS = new Set(['\x90', '\x98', '\x9d', '\x9e', '\x9f']);

function createPlainTextFilter() {
  const decoder = new StringDecoder('utf8');
  let state = 'text';

  function filter(text) {
    let out = '';
    for (const ch of text) {
      if (state === 'text') {
        if (ch === ESC) state = 'esc';
        else if (ch === '\x9b') state = 'csi';
        else if (C1_STRING_INTRODUCERS.has(ch)) state = 'string';
        else if (ch === '\n') out += ch;
        else if (ch === '\t') out += ' ';
        else if (!isControl(ch)) out += ch;
      } else if (state === 'esc') {
        state = ch === '[' ? 'csi' : STRING_INTRODUCERS.has(ch) ? 'string' : 'text';
      } else if (state === 'csi') {
        if (ch >= '\x40' && ch <= '\x7e') state = 'text';
      } else if (state === 'string') {
        if (ch === '\x07' || ch === '\x9c') state = 'text';
        else if (ch === ESC) state = 'string-esc';
      } else {
        // ESC \ ends the string; an ESC with anything else ends it too.
        state = 'text';
      }
    }
    return out;
  }

  return new Transform({
    transform(chunk, _encoding, done) {
      done(null, filter(decoder.write(chunk)));
    },
    flush(done) {
      done(null, filter(decoder.end()));
    },
  });
}

function isControl(ch) {
  const code = ch.codePointAt(0);
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

module.exports = { createPlainTextFilter };
