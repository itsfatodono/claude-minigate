'use strict';

// What the gateway learns at runtime, kept across restarts. Its only writer and reader is the gateway, so it is read once.
// { unsupportedEfforts: { <provider>: { <native model id>: [level] } } }
const fs = require('node:fs');
const { writeFileAtomic } = require('./atomic-file.js');
const { isJsonObject } = require('./json-object.js');

function createLearned({ file }) {
  let loaded = null;

  // A missing or unreadable file is nothing learned yet; the next change replaces it.
  async function load() {
    loaded ??= fs.promises.readFile(file, 'utf8').then(parse, (error) => {
      if (error.code !== 'ENOENT') console.error(`minigate: ignoring ${file}: ${error.code || error.message}`);
      return {};
    });
    return loaded;
  }

  function parse(text) {
    try {
      const parsed = JSON.parse(text);
      if (isJsonObject(parsed)) return parsed;
    } catch {}
    console.error(`minigate: ignoring ${file}: not a JSON object`);
    return {};
  }

  // `model` is a decoded Minigate model id.
  async function unsupportedEfforts(model) {
    return effortsIn(await load(), model);
  }

  // Resolves to every level now ruled out for the model. A write that fails
  // is logged and the levels are still kept for this run.
  async function ruleOutEfforts(model, levels) {
    const { provider, nativeModel } = model;
    const learned = await load();
    const union = [...new Set([...effortsIn(learned, model), ...levels])];
    learned.unsupportedEfforts = { ...learned.unsupportedEfforts, [provider]: { ...learned.unsupportedEfforts?.[provider], [nativeModel]: union } };
    try {
      writeFileAtomic(file, JSON.stringify(learned, null, 2) + '\n', { mode: 0o600 });
    } catch (error) {
      console.error(`minigate: could not record the efforts ${nativeModel} rejected: ${error.message}`);
    }
    return union;
  }

  return { unsupportedEfforts, ruleOutEfforts };
}

function effortsIn(learned, { provider, nativeModel }) {
  const levels = learned.unsupportedEfforts?.[provider]?.[nativeModel];
  return Array.isArray(levels) ? levels.filter((level) => typeof level === 'string') : [];
}

module.exports = { createLearned };
