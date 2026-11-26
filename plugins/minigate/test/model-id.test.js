'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeModelId, decodeModelId } = require('../lib/model-id.js');

test('a Native model id is shown as claude-mg-<provider>-<native-model-id>, with [1m] when asked', () => {
  assert.equal(encodeModelId({ provider: 'codex', nativeModel: 'gpt-6.1-sol' }), 'claude-mg-codex-gpt-6.1-sol');
  assert.equal(encodeModelId({ provider: 'kimi', nativeModel: 'kimi-k3', oneMillion: true }), 'claude-mg-kimi-kimi-k3[1m]');
});

test('a Minigate model id decodes back to its provider and Native model id', () => {
  assert.deepEqual(decodeModelId('claude-mg-codex-gpt-6.1-sol'), { provider: 'codex', nativeModel: 'gpt-6.1-sol', oneMillion: false });
  assert.deepEqual(decodeModelId('claude-mg-grok-grok-4.7[1M]'), { provider: 'grok', nativeModel: 'grok-4.7', oneMillion: true });
});

test('a model whose id would contain a Claude family name gets no Minigate model id', () => {
  for (const nativeModel of ['opus', 'claude-sonnet-5', 'haiku', 'fable', 'gpt-OPUS-x']) {
    assert.equal(encodeModelId({ provider: 'codex', nativeModel }), null, nativeModel);
  }
  assert.equal(decodeModelId('claude-mg-codex-opus'), null);
  assert.equal(decodeModelId('claude-mg-codex-claude-fable-5[1m]'), null);
});

test('a model whose id would not be a safe file name gets no Minigate model id', () => {
  for (const nativeModel of ['gpt/6', '../gpt-6', '.gpt-6', 'gpt 6']) {
    assert.equal(encodeModelId({ provider: 'codex', nativeModel }), null, nativeModel);
  }
  assert.equal(decodeModelId('claude-mg-codex-gpt/6'), null);
});

test('ids that are not of the form claude-mg-<known provider>-<model> do not decode', () => {
  for (const id of ['claude-opus-5-5', 'claude-mg-codex', 'claude-mg-codex-', 'claude-mg-codex-[1m]', 'claude-mg-nope-gpt-6', 'claude-mg--gpt-6', 'x-claude-mg-codex-gpt-6']) {
    assert.equal(decodeModelId(id), null, id);
  }
  assert.equal(encodeModelId({ provider: 'nope', nativeModel: 'gpt-6' }), null);
  assert.equal(encodeModelId({ provider: 'codex', nativeModel: '' }), null);
});

test('OpenCode ids drop the proxy\'s opencode-go/ prefix, and only the prefixed Native model id has one', () => {
  assert.equal(encodeModelId({ provider: 'opencode', nativeModel: 'opencode-go/glm-5', oneMillion: true }), 'claude-mg-opencode-glm-5[1m]');
  assert.deepEqual(decodeModelId('claude-mg-opencode-glm-5[1m]'), { provider: 'opencode', nativeModel: 'opencode-go/glm-5', oneMillion: true });
  assert.deepEqual(decodeModelId('claude-mg-opencode-kimi-k3'), { provider: 'opencode', nativeModel: 'opencode-go/kimi-k3', oneMillion: false });
  assert.equal(encodeModelId({ provider: 'opencode', nativeModel: 'glm-5' }), null);
  assert.equal(encodeModelId({ provider: 'opencode', nativeModel: 'opencode-go/' }), null);
  assert.equal(encodeModelId({ provider: 'opencode', nativeModel: 'opencode-go/claude-haiku-5-5' }), null);
  assert.equal(decodeModelId('claude-mg-opencode-claude-haiku-5-5'), null);
  assert.equal(encodeModelId({ provider: 'codex', nativeModel: 'opencode-go/glm-5' }), null);
});
