// KJC-TSK-1850: the panel fetch shared by the one-factory stage and the map.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchPanel } from '../public/stage/panel.js';

const answer = (body) => vi.fn(async () => ({ json: async () => body }));

describe('fetchPanel', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the project panel with the token and returns it', async () => {
    const fetchMock = answer({ ok: true, panel: { reviewer: 'codex' } });
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchPanel('a b', 'tok')).toEqual({ reviewer: 'codex' });
    expect(fetchMock).toHaveBeenCalledWith('/api/governance/panel?project=a%20b', { headers: { Authorization: 'Bearer tok' } });
  });

  it('returns null and warns when the board has no panel or does not answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', answer({ ok: false, error: 'none' }));
    expect(await fetchPanel('p', '')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect(await fetchPanel('p', '')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
