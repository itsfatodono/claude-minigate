'use strict';

// OpenCode Go's Catalog, with each model's context limit and effort levels. Every
// good read is kept on disk, { readAt: <ms>, models: [entry] }, and stands in
// while OpenCode Go cannot be read.
const fs = require('node:fs');
const { writeFileAtomic } = require('./atomic-file.js');
const { isJsonObject } = require('./json-object.js');

const TIMEOUT_MS = 5000;

class OpenCodeCatalogUnavailableError extends Error {}

function createOpenCodeCatalog({ opencodeBaseUrl, opencodeCatalogFile }) {
  async function read() {
    let entries;
    try {
      entries = await fetchList(opencodeBaseUrl);
    } catch (error) {
      const reason = `cannot read OpenCode Go's model list at ${opencodeBaseUrl}: ${error.cause?.code || error.message}`;
      const copy = readCopy();
      if (!copy) throw new OpenCodeCatalogUnavailableError(`${reason}, and minigate has no earlier copy of it`);
      return { ...copy, copyReason: reason };
    }
    const readAt = Date.now();
    try {
      writeFileAtomic(opencodeCatalogFile, `${JSON.stringify({ readAt, models: entries })}\n`);
    } catch (error) {
      console.error(`minigate: could not keep a copy of OpenCode Go's Catalog in ${opencodeCatalogFile}: ${error.message}`);
    }
    return { models: byId(entries), readAt };
  }

  // A copy that cannot be read is no copy: the next good read replaces it.
  function readCopy() {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(opencodeCatalogFile, 'utf8'));
    } catch {
      return null;
    }
    if (!isJsonObject(parsed) || !Number.isFinite(parsed.readAt) || !Array.isArray(parsed.models)) return null;
    return { models: byId(parsed.models), readAt: parsed.readAt };
  }

  return { read, readCopy };
}

async function fetchList(baseUrl) {
  const url = `${baseUrl}/v1/models`;
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const parsed = await res.json();
  if (!Array.isArray(parsed?.data)) throw new Error('the answer holds no model list');
  return parsed.data.filter(hasId);
}

function byId(entries) {
  return new Map(entries.filter(hasId).map((entry) => [entry.id, entry]));
}

function hasId(entry) {
  return typeof entry?.id === 'string';
}

module.exports = { createOpenCodeCatalog, OpenCodeCatalogUnavailableError };
