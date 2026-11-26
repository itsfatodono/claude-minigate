'use strict';

// Generated agents live in `<claude dir>/agents/minigate/`, one file per
// target model. minigate owns a file only when it carries the marker line: an
// unmarked file is never overwritten or deleted, whatever its name.
const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('./atomic-file.js');
const { shortModelId } = require('./model-id.js');

const MARKER = '<!-- generated-by: minigate -->';
const OWN_DIR = 'minigate';

// `agentsRoot` is Claude Code's `agents` folder; `models` are target models
// ({ provider, nativeModel, id }). Returns the file names written and removed,
// the ones left alone because they are not minigate's (`foreign`), and the
// agent names not written because another agent file uses them (`nameTaken`).
function syncGeneratedAgents(agentsRoot, models) {
  const agentsDir = path.join(agentsRoot, OWN_DIR);
  const result = { written: [], removed: [], foreign: [], nameTaken: [] };
  const wanted = new Map();
  for (const model of models) {
    const file = fileName(model);
    const current = readIfPresent(path.join(agentsDir, file));
    if (current != null && !isMarked(current)) result.foreign.push(file);
    else wanted.set(file, agentText(model));
  }
  const takenNames = namesOfOtherAgents(agentsRoot, agentsDir, [...result.foreign]);
  for (const [file, text] of wanted) {
    const name = agentName(text);
    if (!takenNames.has(name)) continue;
    result.nameTaken.push({ name, file: takenNames.get(name) });
    wanted.delete(file);
  }
  for (const [file, text] of wanted) {
    const target = path.join(agentsDir, file);
    if (readIfPresent(target) === text) continue;
    writeFileAtomic(target, text);
    result.written.push(file);
  }
  for (const file of listAgentFiles(agentsDir)) {
    if (wanted.has(file)) continue;
    const target = path.join(agentsDir, file);
    if (!isMarked(readIfPresent(target) ?? '')) continue;
    fs.rmSync(target, { force: true });
    result.removed.push(file);
  }
  return result;
}

// Claude Code knows an agent by its `name:`, wherever its file sits under
// agents/. Maps each name to a file holding it, relative to `agentsRoot`;
// minigate's own files and the foreign files already reported do not count.
function namesOfOtherAgents(agentsRoot, agentsDir, foreign) {
  const skip = new Set(foreign.map((file) => path.join(agentsDir, file)));
  const names = new Map();
  for (const file of agentFilesUnder(agentsRoot)) {
    if (skip.has(file)) continue;
    const text = readIfPresent(file) ?? '';
    if (path.dirname(file) === agentsDir && isMarked(text)) continue;
    const name = agentName(text);
    if (name && !names.has(name)) names.set(name, path.relative(agentsRoot, file));
  }
  return names;
}

function agentFilesUnder(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return agentFilesUnder(full);
    return entry.isFile() && entry.name.endsWith('.md') ? [full] : [];
  });
}

// The `name:` of the front matter, or null without one.
function agentName(text) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const line = front?.[1].split(/\r?\n/).find((l) => /^name\s*:/.test(l));
  const value = line?.slice(line.indexOf(':') + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
  return value || null;
}

function fileName(model) {
  return `${shortModelId(model)}.md`;
}

function agentText(model) {
  const description = `General-purpose agent that runs on the model ${model.nativeModel} from the ${model.provider} provider, through minigate. Hand it any task meant for that model.`;
  return [
    '---',
    `name: mg-${shortModelId(model)}`,
    `description: ${JSON.stringify(description)}`,
    `model: ${model.id}`,
    '---',
    '',
    MARKER,
    '',
    'You are a general-purpose agent. Carry out the task you are given completely, using whatever tools it needs, and report back what you did and found.',
    '',
  ].join('\n');
}

function isMarked(text) {
  return text.split(/\r?\n/).some((line) => line.trim() === MARKER);
}

function listAgentFiles(agentsDir) {
  try {
    return fs.readdirSync(agentsDir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function readIfPresent(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

module.exports = { syncGeneratedAgents };
