import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import yaml from 'js-yaml';
import { readConfig, writeConfigPatch, EDITABLE_FIELDS } from '../src/config-yaml.js';

let tmpHome;
let savedKjHome;

beforeEach(() => {
  tmpHome = join(tmpdir(), `kj-cfg-${process.pid}-${Date.now()}`);
  mkdirSync(tmpHome, { recursive: true });
  savedKjHome = process.env.KJ_HOME;
  process.env.KJ_HOME = tmpHome;
});

afterEach(() => {
  if (savedKjHome === undefined) delete process.env.KJ_HOME;
  else process.env.KJ_HOME = savedKjHome;
  try { rmSync(tmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
});

function writeYml(content) {
  writeFileSync(join(tmpHome, 'kj.config.yml'), content, 'utf8');
}
function readYmlBack() {
  return yaml.load(readFileSync(join(tmpHome, 'kj.config.yml'), 'utf8'), { json: true });
}

describe('readConfig', () => {
  it('returns sensible defaults when the file does not exist yet', () => {
    const cfg = readConfig();
    expect(cfg.exists).toBe(false);
    expect(cfg.fields.length).toBe(EDITABLE_FIELDS.length);
    const coder = cfg.fields.find(f => f.key === 'coder');
    expect(coder.value).toBe('claude');     // default
  });

  it('reads existing values from the yml', () => {
    writeYml('coder: codex\nreviewer: claude\nsession:\n  max_iteration_minutes: 5\n');
    const cfg = readConfig();
    expect(cfg.exists).toBe(true);
    expect(cfg.fields.find(f => f.key === 'coder').value).toBe('codex');
    expect(cfg.fields.find(f => f.key === 'reviewer').value).toBe('claude');
    expect(cfg.fields.find(f => f.key === 'maxIterationMinutes').value).toBe(5);
  });

  it.each([
    ['coder', 'gemini', 'reviewer'],
    ['reviewer', 'opencode', 'coder'],
  ])('includes the saved %s value only in its own options', (role, agent, otherRole) => {
    const originalFields = structuredClone(EDITABLE_FIELDS);
    writeYml(`${role}: ${agent}\n`);
    const cfg = readConfig();
    const field = cfg.fields.find(f => f.key === role);
    const other = cfg.fields.find(f => f.key === otherRole);
    expect(field.value).toBe(agent);
    expect(field.options).toContain('agy');
    expect(field.options).toContain(agent);
    expect(other.options).not.toContain(agent);
    expect(EDITABLE_FIELDS).toEqual(originalFields);
  });

  it('derives modelMode=auto when no roles.<r>.model is set', () => {
    writeYml('coder: claude\n');
    const cfg = readConfig();
    expect(cfg.fields.find(f => f.key === 'modelMode').value).toBe('auto');
  });

  it('derives modelMode=sonnet when every role pins sonnet', () => {
    writeYml(`coder: claude\nroles:\n  coder: { model: sonnet }\n  reviewer: { model: sonnet }\n  planner: { model: sonnet }\n  architect: { model: sonnet }\n  triage: { model: sonnet }\n  researcher: { model: sonnet }\n  tester: { model: sonnet }\n  security: { model: sonnet }\n  refactorer: { model: sonnet }\n  impeccable: { model: sonnet }\n`);
    const cfg = readConfig();
    expect(cfg.fields.find(f => f.key === 'modelMode').value).toBe('sonnet');
  });
});

describe('writeConfigPatch', () => {
  it('preserves an unlisted coder when the modal saves all fields', () => {
    writeYml('coder: opencode\nsession:\n  max_iteration_minutes: 5\n');
    const fields = readConfig().fields;
    const patch = Object.fromEntries(fields.map(f => [f.key, f.value]));
    patch.maxIterationMinutes = 10;
    const result = writeConfigPatch(patch);
    expect(result.written).toBe(true);
    expect(result.errors).toEqual([]);
    expect(readYmlBack().coder).toBe('opencode');
    expect(readYmlBack().session.max_iteration_minutes).toBe(10);
  });

  it('rejects changing the saved coder to an unlisted value', () => {
    writeYml('coder: claude\n');
    const result = writeConfigPatch({ coder: 'opencode' });
    expect(result.written).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(readYmlBack().coder).toBe('claude');
  });

  it('writes a fresh yml when the file does not exist', () => {
    const r = writeConfigPatch({ coder: 'codex', maxIterationMinutes: 10 });
    expect(r.written).toBe(true);
    expect(r.errors).toEqual([]);
    const yml = readYmlBack();
    expect(yml.coder).toBe('codex');
    expect(yml.session.max_iteration_minutes).toBe(10);
  });

  it('preserves unrelated keys (whitelist semantics)', () => {
    writeYml('coder: claude\nbecaria:\n  enabled: true\n  custom_field: kept\n');
    const r = writeConfigPatch({ coder: 'codex' });
    expect(r.written).toBe(true);
    const yml = readYmlBack();
    expect(yml.coder).toBe('codex');
    expect(yml.becaria).toEqual({ enabled: true, custom_field: 'kept' });
  });

  it('rejects unknown keys', () => {
    const r = writeConfigPatch({ doesNotExist: 'foo' });
    expect(r.written).toBe(false);
    expect(r.errors[0]).toMatch(/Campo desconocido/);
  });

  it('rejects out-of-range numbers', () => {
    const r = writeConfigPatch({ maxIterationMinutes: 9999 });
    expect(r.written).toBe(false);
    expect(r.errors[0]).toMatch(/máximo/);
  });

  it('rejects invalid select values', () => {
    const r = writeConfigPatch({ coder: 'gpt-99' });
    expect(r.written).toBe(false);
    expect(r.errors[0]).toMatch(/Permitidos/);
  });

  it('modelMode=sonnet pins every editable role to sonnet', () => {
    const r = writeConfigPatch({ modelMode: 'sonnet' });
    expect(r.written).toBe(true);
    const yml = readYmlBack();
    expect(yml.roles.coder.model).toBe('sonnet');
    expect(yml.roles.reviewer.model).toBe('sonnet');
    expect(yml.roles.planner.model).toBe('sonnet');
  });

  it('modelMode=auto removes the role.model overrides without nuking other role keys', () => {
    writeYml(`coder: claude\nroles:\n  coder: { model: sonnet, provider: claude }\n  reviewer: { model: sonnet }\n`);
    const r = writeConfigPatch({ modelMode: 'auto' });
    expect(r.written).toBe(true);
    const yml = readYmlBack();
    expect(yml.roles.coder.model).toBeUndefined();
    expect(yml.roles.coder.provider).toBe('claude');     // preserved
    // Empty role objects get cleaned up
    expect(yml.roles.reviewer).toBeUndefined();
  });

  it('keeps a .bak file when overwriting', () => {
    writeYml('coder: claude\n');
    writeConfigPatch({ coder: 'codex' });
    expect(existsSync(join(tmpHome, 'kj.config.yml.bak'))).toBe(true);
    expect(readFileSync(join(tmpHome, 'kj.config.yml.bak'), 'utf8')).toMatch(/coder: claude/);
  });

  it('is atomic (no partial write on validation error)', () => {
    writeYml('coder: claude\n');
    const r = writeConfigPatch({ coder: 'codex', doesNotExist: 'foo' });
    expect(r.written).toBe(false);
    // Original file untouched.
    expect(readFileSync(join(tmpHome, 'kj.config.yml'), 'utf8')).toMatch(/coder: claude/);
  });
});
