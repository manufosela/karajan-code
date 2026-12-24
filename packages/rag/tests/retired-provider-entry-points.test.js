import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdapterRegistry } from '../src/ai/adapter-registry.js';
import { routeProvider, routeProviders } from '../src/ai/retired-providers.js';
import { runMultiCli } from '../src/ai/multi-cli-orchestrator.js';
import { evaluateMultiJudge } from '../src/evaluation/multi-judge-evaluator.js';
import { createDefaultRoleRegistry } from '../src/registry/default-role-registry.js';
import { validateSensitivityPolicy, resolveAdapterFor, isProviderAllowed } from '../src/policy/sensitivity-policy.js';

const logger = { info() {}, warn() {}, error() {} };

function makeRegistry(calls) {
  const registry = new AdapterRegistry();
  for (const provider of ['claude', 'agy']) {
    registry.register(provider, async () => {
      calls.push(provider);
      return { provider, parsedOutput: { format: 'json', json: { score: 0.8, answer: 'MARKER_ANSWER' } } };
    });
  }
  return registry;
}

test('runMultiCli routes the retired provider to agy and warns once', async (t) => {
  const calls = [];
  const registry = makeRegistry(calls);
  const warn = t.mock.method(console, 'warn', () => {});
  let results;
  await assert.doesNotReject(async () => { results = await runMultiCli('MARKER_PROMPT', { providers: ['gemini'], registry }); });
  assert.deepEqual(calls, ['agy']);
  assert.deepEqual(results.map((result) => result.provider), ['agy']);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('runMultiCli deduplicates the successor when both names are requested', async (t) => {
  const calls = [];
  const registry = makeRegistry(calls);
  const warn = t.mock.method(console, 'warn', () => {});
  let results;
  await assert.doesNotReject(async () => { results = await runMultiCli('MARKER_PROMPT', { providers: ['claude', 'gemini', 'agy'], registry }); });
  assert.deepEqual(calls, ['claude', 'agy']);
  assert.deepEqual(results.map((result) => result.provider), ['claude', 'agy']);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('multi-judge routes the retired judge to agy and names it in the report', async (t) => {
  const calls = [];
  const registry = makeRegistry(calls);
  const warn = t.mock.method(console, 'warn', () => {});
  let report;
  await assert.doesNotReject(async () => { report = await evaluateMultiJudge({ registry, providers: ['claude', 'gemini'], input: { query: 'MARKER_QUERY', answer: 'MARKER_ANSWER' } }); });
  assert.deepEqual(calls, ['claude', 'agy']);
  assert.deepEqual(report.verdicts.map((verdict) => verdict.provider), ['claude', 'agy']);
  assert.equal(report.verdicts[1].score, 0.8);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('multi-judge preserves a custom gemini judge in a get-only registry', async (t) => {
  const calls = [];
  const custom = async () => { calls.push('gemini'); return { parsedOutput: { json: { score: 0.7 } } }; };
  const agy = async () => { calls.push('agy'); return { parsedOutput: { json: { score: 0.8 } } }; };
  const registry = { get: (name) => name === 'gemini' ? custom : agy };
  const warn = t.mock.method(console, 'warn', () => {});
  const report = await evaluateMultiJudge({ registry, providers: ['gemini'], input: { query: 'MARKER_QUERY', answer: 'MARKER_ANSWER' } });
  assert.deepEqual(calls, ['gemini']);
  assert.equal(report.verdicts[0].provider, 'gemini');
  assert.equal(report.verdicts[0].score, 0.7);
  assert.equal(warn.mock.callCount(), 0);
});

test('multi-judge routes a missing throwing get-only registry entry to agy', async (t) => {
  const calls = [];
  const registry = { get: (name) => {
    if (name === 'gemini') throw new Error('not registered');
    if (name === 'agy') return async () => { calls.push('agy'); return { parsedOutput: { json: { score: 0.8 } } }; };
    throw new Error('unexpected provider');
  } };
  const warn = t.mock.method(console, 'warn', () => {});
  const report = await evaluateMultiJudge({ registry, providers: ['gemini'], input: { query: 'MARKER_QUERY', answer: 'MARKER_ANSWER' } });
  assert.deepEqual(calls, ['agy']);
  assert.equal(report.verdicts[0].provider, 'agy');
  assert.equal(report.verdicts[0].score, 0.8);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('multi-judge routes an undefined get-only registry entry to agy', async (t) => {
  const calls = [];
  const registry = { get: (name) => name === 'agy' ? async () => {
    calls.push('agy');
    return { parsedOutput: { json: { score: 0.8 } } };
  } : undefined };
  const warn = t.mock.method(console, 'warn', () => {});
  const report = await evaluateMultiJudge({ registry, providers: ['gemini'], input: { query: 'MARKER_QUERY', answer: 'MARKER_ANSWER' } });
  assert.deepEqual(calls, ['agy']);
  assert.equal(report.verdicts[0].provider, 'agy');
  assert.equal(report.verdicts[0].score, 0.8);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('default role registry uses agy for a retired generation provider', (t) => {
  const registry = makeRegistry([]);
  const warn = t.mock.method(console, 'warn', () => {});
  let roles;
  assert.doesNotThrow(() => { roles = createDefaultRoleRegistry({ logger, adapterRegistry: registry, generationProvider: 'gemini' }); });
  assert.equal(roles.has('generator'), true);
  assert.equal(roles.resolve('generator').adapter, registry.get('agy'));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('a caller registered gemini adapter takes precedence over migration', async (t) => {
  const calls = [];
  const registry = makeRegistry(calls);
  const custom = async () => { calls.push('gemini'); return { provider: 'gemini', parsedOutput: { format: 'json', json: { score: 0.7 } } }; };
  registry.register('gemini', custom);
  const warn = t.mock.method(console, 'warn', () => {});
  let results;
  let report;
  let roles;
  await assert.doesNotReject(async () => { results = await runMultiCli('MARKER_PROMPT', { providers: ['gemini'], registry }); });
  await assert.doesNotReject(async () => { report = await evaluateMultiJudge({ registry, providers: ['gemini'], input: { query: 'MARKER_QUERY', answer: 'MARKER_ANSWER' } }); });
  assert.doesNotThrow(() => { roles = createDefaultRoleRegistry({ logger, adapterRegistry: registry, generationProvider: 'gemini' }); });
  assert.deepEqual(calls, ['gemini', 'gemini']);
  assert.equal(results[0].provider, 'gemini');
  assert.equal(report.verdicts[0].provider, 'gemini');
  assert.equal(roles.resolve('generator').adapter, custom);
  assert.equal(warn.mock.callCount(), 0);
});

test('a migrated policy resolves retired preferences but authorizes exact names', (t) => {
  t.mock.method(console, 'warn', () => {});
  const policy = validateSensitivityPolicy({ public: ['claude', 'gemini'], internal: ['claude'], confidential: ['ollama'] });
  assert.equal(resolveAdapterFor({ policy, sensitivity: 'public', preferred: 'gemini' }), 'agy');
  assert.equal(isProviderAllowed(policy, 'public', 'gemini'), false);
  assert.equal(isProviderAllowed(policy, 'public', 'agy'), true);
  assert.equal(isProviderAllowed(policy, 'internal', 'gemini'), false);
});

test('redaction authorizes the routed generation provider under a migrated policy', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const policy = validateSensitivityPolicy({ public: ['claude', 'gemini'], internal: ['claude'], confidential: ['ollama'] });
  warn.mock.resetCalls();
  const registry = makeRegistry([]);
  const roles = createDefaultRoleRegistry({ logger, adapterRegistry: registry, policy, generationProvider: 'gemini' });
  let result;
  await assert.doesNotReject(async () => {
    result = await roles.resolve('redaction').run({ query: 'MARKER_QUERY', contextChunks: [{ id: 'MARKER_CHUNK', score: 1, vector: [], metadata: { content: 'MARKER_CONTENT', sensitivity: 'public' } }] }, {});
  });
  assert.equal(result.contextChunks[0].metadata.content, 'MARKER_CONTENT');
  assert.equal(roles.resolve('generator').adapter, registry.get('agy'));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('redaction authorizes the routed explicit target provider under a migrated policy', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const policy = validateSensitivityPolicy({ public: ['claude', 'gemini'], internal: ['claude'], confidential: ['ollama'] });
  warn.mock.resetCalls();
  const registry = makeRegistry([]);
  const roles = createDefaultRoleRegistry({ logger, adapterRegistry: registry, policy, generationProvider: 'gemini', targetProvider: 'gemini', evaluationProviders: ['gemini'] });
  let result;
  await assert.doesNotReject(async () => {
    result = await roles.resolve('redaction').run({ query: 'MARKER_QUERY', contextChunks: [{ id: 'MARKER_CHUNK', score: 1, vector: [], metadata: { content: 'MARKER_CONTENT', sensitivity: 'public' } }] }, {});
  });
  assert.equal(result.contextChunks[0].metadata.content, 'MARKER_CONTENT');
  assert.equal(roles.resolve('generator').adapter, registry.get('agy'));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('redaction blocks a caller registered gemini adapter when only agy is authorized', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const registry = makeRegistry([]);
  const custom = async () => ({});
  registry.register('gemini', custom);
  const policy = validateSensitivityPolicy({ public: ['agy'], internal: ['agy'], confidential: ['agy'] });
  const roles = createDefaultRoleRegistry({ logger, adapterRegistry: registry, policy, generationProvider: 'gemini' });
  assert.equal(roles.resolve('generator').adapter, custom);
  await assert.rejects(() => roles.resolve('redaction').run({ query: 'MARKER_QUERY', contextChunks: [{ id: 'MARKER_CHUNK', score: 1, vector: [], metadata: { content: 'MARKER_CONTENT', sensitivity: 'public' } }] }, {}), /policy.*gemini/i);
  assert.equal(warn.mock.callCount(), 0);
});

test('a retired preference invokes the authorized adapter, not a custom gemini adapter', async (t) => {
  const calls = [];
  const registry = makeRegistry(calls);
  registry.register('gemini', async () => { calls.push('gemini'); return {}; });
  const get = t.mock.method(registry, 'get');
  const policy = validateSensitivityPolicy({ public: ['agy'], internal: ['agy'], confidential: ['agy'] });
  const resolved = resolveAdapterFor({ policy, sensitivity: 'public', preferred: 'gemini' });
  await registry.get(resolved)('MARKER_PROMPT');
  assert.equal(resolved, 'agy');
  assert.equal(isProviderAllowed(policy, 'public', resolved), true);
  assert.deepEqual(get.mock.calls.map((call) => call.arguments[0]), [resolved]);
  assert.deepEqual(calls, ['agy']);
});

test('routeProvider preserves registered names and otherwise routes retired names', () => {
  const registry = makeRegistry([]);
  assert.equal(routeProvider(registry, 'gemini'), 'agy');
  assert.equal(routeProvider(registry, 'claude'), 'claude');
  assert.equal(routeProvider({}, 'gemini'), 'agy');
  registry.register('gemini', async () => ({}));
  assert.equal(routeProvider(registry, 'gemini'), 'gemini');
});

test('routeProviders deduplicates routed names in order and warns once', (t) => {
  const registry = makeRegistry([]);
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(routeProviders(registry, ['claude', 'gemini', 'agy', 'gemini']), ['claude', 'agy']);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments.join(' '), /gemini.*retired/i);
});

test('routeProviders preserves a custom gemini adapter without a retirement warning', (t) => {
  const registry = makeRegistry([]);
  registry.register('gemini', async () => ({}));
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(routeProviders(registry, ['gemini', 'agy', 'gemini']), ['gemini', 'agy']);
  assert.equal(warn.mock.callCount(), 0);
});

test('entry points do not warn when no retired provider is requested', async (t) => {
  const registry = makeRegistry([]);
  const warn = t.mock.method(console, 'warn', () => {});
  await assert.doesNotReject(() => runMultiCli('MARKER_PROMPT', { providers: ['agy'], registry }));
  await assert.doesNotReject(() => evaluateMultiJudge({ registry, providers: ['agy'], input: { query: 'MARKER_QUERY', answer: 'MARKER_ANSWER' } }));
  assert.doesNotThrow(() => createDefaultRoleRegistry({ logger, adapterRegistry: registry, generationProvider: 'agy' }));
  assert.equal(warn.mock.callCount(), 0);
});
