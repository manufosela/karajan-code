import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStrictJsonPrompt } from '../src/ai/adapters/agy-cli-adapter.js';
import {
  RETIRED_PROVIDERS, successorOf, retiredProviderNotice, migrateProviderList,
} from '../src/ai/retired-providers.js';

test('agy strict JSON prompt preserves the user request and asks for JSON only', () => {
  const prompt = buildStrictJsonPrompt('MARKER_USER_REQUEST');
  assert.match(prompt, /MARKER_USER_REQUEST/);
  assert.match(prompt, /JSON/i);
  assert.match(prompt, /sin texto adicional/i);
  assert.match(prompt, /answer/);
});

test('the retirement registry maps the Gemini CLI to agy', () => {
  assert.equal(RETIRED_PROVIDERS.gemini, 'agy');
});

test('successorOf replaces Gemini and preserves other providers', () => {
  assert.equal(successorOf('gemini'), 'agy');
  assert.equal(successorOf('agy'), 'agy');
  assert.equal(successorOf('vertex'), 'vertex');
  assert.equal(successorOf('toString'), 'toString');
});

test('retirement notice identifies the retired CLI and its replacement', () => {
  const notice = retiredProviderNotice('gemini');
  assert.match(notice, /gemini/i);
  assert.match(notice, /retired/i);
  assert.match(notice, /agy/i);
});

test('provider list migration preserves order, deduplicates and warns once', () => {
  const notices = [];
  const names = ['claude', 'gemini', 'agy', 'gemini', 'vertex'];
  const result = migrateProviderList(names, message => notices.push(message));
  assert.deepEqual(result, ['claude', 'agy', 'vertex']);
  assert.deepEqual(names, ['claude', 'gemini', 'agy', 'gemini', 'vertex']);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /gemini.*retired/i);
  assert.match(notices[0], /agy/i);
});

test('provider list without a retired CLI produces no notice', () => {
  const notices = [];
  const result = migrateProviderList(['vertex', 'agy'], message => notices.push(message));
  assert.deepEqual(result, ['vertex', 'agy']);
  assert.deepEqual(notices, []);
});
