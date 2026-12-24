import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debateOf, NOTEBOOKS_DIR, parseDebate } from '../src/stage-debate.js';

const header = (card = 'HU-7') => `# Notebook ${card}: MARKER_TITLE\n\nPanel: tester: codex (default model); coder: claude (MARKER_MODEL); reviewer: agy (default model).\nLocal to this lane's .karajan, never committed.\n\n`;
const first = '## Round 1\n\n### tester: codex (default model)\n\nAgrees: yes\n- Use cases: MARKER_ONE\n\n### coder: claude (MARKER_MODEL)\n\nAgrees: yes\n- Use cases: MARKER_ONE\n- Security: MARKER_ONE\n\n### reviewer: agy (default model)\n\nAgrees: yes\n- Security: MARKER_ONE\n\n';
const contract = '## Contract\n\n### Use cases\n\n- MARKER_ONE\n\n### Corner cases\n\n- MARKER_CORNER\n\n### Security\n\n- MARKER_ONE\n\n### Applicable rules\n\n- MARKER_RULE\n\n## Signatures\n\n- tester: codex (default model)\n- coder: claude (MARKER_MODEL)\n- reviewer: agy (default model)\n';
const panel = [{ role: 'tester', agent: 'codex', model: null }, { role: 'coder', agent: 'claude', model: 'MARKER_MODEL' }, { role: 'reviewer', agent: 'agy', model: null }];

describe('parseDebate', () => {
  it('keeps proposed items out of turns and the contract and counts them as new in a later turn', () => {
    const proposed = '## Proposed contract items (kj review)\n\n- Use cases: MARKER_PROPOSED\n\n';
    const turn = '## Round 1\n\n### tester: codex (default model)\n\nAgrees: yes\n- Use cases: MARKER_PROPOSED\n';
    expect(parseDebate(header() + proposed + turn)).toEqual({
      card: 'HU-7', panel, rounds: [[{ role: 'tester', agree: false, items: [{ kind: 'use_cases', text: 'MARKER_PROPOSED' }] }]],
      contract: [], ended: null,
    });
  });

  it('reads the named panel, ordered turns, categories, contract and signatures', () => {
    expect(parseDebate(header() + first + contract)).toEqual({ card: 'HU-7', panel, rounds: [[
      { role: 'tester', agree: false, items: [{ kind: 'use_cases', text: 'MARKER_ONE' }] },
      { role: 'coder', agree: false, items: [{ kind: 'use_cases', text: 'MARKER_ONE' }, { kind: 'security', text: 'MARKER_ONE' }] },
      { role: 'reviewer', agree: true, items: [{ kind: 'security', text: 'MARKER_ONE' }] },
    ]], contract: [{ kind: 'use_cases', text: 'MARKER_ONE' }, { kind: 'corner_cases', text: 'MARKER_CORNER' }, { kind: 'security', text: 'MARKER_ONE' }, { kind: 'rules', text: 'MARKER_RULE' }], ended: 'signed' });
  });

  it('preserves multiple rounds and a no even when its items are already known', () => {
    const text = header() + first + '## Round 2\n\n### tester: codex (default model)\n\nAgrees: no\n- Use cases: MARKER_ONE\n\n### coder: claude (MARKER_MODEL)\n\nAgrees: yes\n- Use cases: MARKER_ONE\n';
    expect(parseDebate(text)).toMatchObject({ rounds: [expect.any(Array), [{ role: 'tester', agree: false }, { role: 'coder', agree: true }]], ended: null });
  });

  it('recognizes stopped and does not sign a contract without its signatures', () => {
    expect(parseDebate(header() + first + 'Stopped without a contract: MARKER_REASON\n').ended).toBe('stopped');
    expect(parseDebate(header() + first + contract.split('## Signatures')[0]).ended).toBeNull();
  });

  it('ignores non-notebooks and keeps readable content when a turn is incomplete or an item resembles a heading', () => {
    expect(parseDebate('MARKER_NOT_A_NOTEBOOK')).toBeNull();
    const partial = header() + '## Round 1\n\n### tester: codex (default model)\n\nAgrees: no\n- Use cases: ## Contract\n\n### coder: claude (MARKER_MODEL)\n\nAgrees:';
    expect(parseDebate(partial)).toMatchObject({ card: 'HU-7', rounds: [[{ role: 'tester', items: [{ kind: 'use_cases', text: '## Contract' }] }]], ended: null });
  });
});

describe('debateOf', () => {
  let dir, notes;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'stage-debate-')); notes = join(dir, ...NOTEBOOKS_DIR); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it('exports the notebook directory segments', () => { expect(NOTEBOOKS_DIR).toEqual(['.karajan', 'notebooks']); });
  it('returns null when the notebook folder is absent', () => { expect(debateOf(dir)).toBeNull(); });
  it.each(['.karajan', 'notebooks'])('does not follow a symlinked %s directory outside the lane', (linked) => {
    const outside = join(dir, 'outside');
    const lane = join(dir, 'lane');
    mkdirSync(join(outside, 'notebooks'), { recursive: true });
    mkdirSync(lane);
    writeFileSync(join(outside, 'notebooks', 'HU-7.md'), header() + first + contract);
    if (linked === '.karajan') symlinkSync(outside, join(lane, '.karajan'));
    else {
      mkdirSync(join(lane, '.karajan'));
      symlinkSync(join(outside, 'notebooks'), join(lane, '.karajan', 'notebooks'));
    }
    expect(debateOf(lane)).toBeNull();
  });
  it.each([true, false])('skips a mismatched newer notebook with its lock (valid fallback: %s)', (hasFallback) => {
    mkdirSync(notes, { recursive: true });
    const valid = join(notes, 'HU-6.md');
    if (hasFallback) {
      writeFileSync(valid, header('HU-6') + first + contract);
      utimesSync(valid, new Date(1000), new Date(1000));
    }
    writeFileSync(join(notes, 'HU-8.md'), header('HU-7') + first);
    writeFileSync(join(notes, 'HU-8.lock'), '');
    if (hasFallback) expect(debateOf(dir)).toMatchObject({ card: 'HU-6', state: 'signed', turn: null });
    else expect(debateOf(dir)).toBeNull();
  });
  it('reads the most recently written notebook and follows its lock and next role', () => {
    mkdirSync(notes, { recursive: true });
    const old = join(notes, 'HU-6.md');
    const current = join(notes, 'HU-7.md');
    writeFileSync(old, header('HU-6') + first + contract);
    writeFileSync(current, header() + '## Round 1\n\n### tester: codex (default model)\n\nAgrees: no\n');
    utimesSync(old, new Date(1000), new Date(1000));
    writeFileSync(join(notes, 'HU-7.lock'), '');
    expect(debateOf(dir)).toMatchObject({ card: 'HU-7', state: 'debating', turn: 'coder' });
    rmSync(join(notes, 'HU-7.lock'));
    expect(debateOf(dir)).toMatchObject({ card: 'HU-7', state: 'stopped', turn: null });
    writeFileSync(current, header() + first + contract);
    expect(debateOf(dir)).toMatchObject({ state: 'signed', turn: null });
  });
  it('skips links, directories, oversized files and FIFOs without blocking', () => {
    mkdirSync(notes, { recursive: true });
    const good = join(notes, 'HU-1.md');
    writeFileSync(good, header('HU-1') + first + contract);
    utimesSync(good, new Date(1000), new Date(1000));
    symlinkSync(good, join(notes, 'HU-2.md'));
    mkdirSync(join(notes, 'HU-3.md'));
    writeFileSync(join(notes, 'HU-4.md'), 'x'.repeat(512 * 1024 + 1));
    execFileSync('mkfifo', [join(notes, 'HU-5.md')]);
    expect(debateOf(dir)).toMatchObject({ card: 'HU-1', state: 'signed' });
  });
  it('skips an unreadable notebook when the operating system denies access', () => {
    mkdirSync(notes, { recursive: true });
    const file = join(notes, 'HU-7.md');
    writeFileSync(file, header() + first);
    chmodSync(file, 0);
    if (process.getuid?.() !== 0) expect(debateOf(dir)).toBeNull();
    else expect(debateOf(dir)).toMatchObject({ card: 'HU-7' });
  });
});
