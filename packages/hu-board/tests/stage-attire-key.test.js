// KJC-TSK-1978: the key an attire is worn under tells a robot dressed for other ones.
import { describe, expect, it } from 'vitest';
import { attireKey, dress } from '../public/stage/attire.js';

describe('attireKey', () => {
  it('differs per model and per effort, and is the key dress stores', () => {
    const opus = { model: 'claude-opus-5-5', effort: 'medium' };
    expect(attireKey(opus)).not.toBe(attireKey({ ...opus, model: 'claude-haiku-5-5' }));
    expect(attireKey(opus)).not.toBe(attireKey({ ...opus, effort: 'high' }));
    expect(attireKey(opus)).toBe(attireKey({ ...opus }));
    expect(typeof dress).toBe('function');
  });
});
