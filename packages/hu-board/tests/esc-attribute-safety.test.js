// esc() must be safe inside quoted attribute values and jsArg() inside inline handlers.
// formatters.js is a classic script: load it into a node:vm context.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const src = readFileSync(
  fileURLToPath(new URL('../public/utils/formatters.js', import.meta.url)),
  'utf8'
);
const ctx = {};
vm.createContext(ctx);
vm.runInContext(src, ctx);

const ENTITIES = { '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };
const decode = (s) => s.replace(/&(quot|#39|lt|gt|amp);/g, (m) => ENTITIES[m]);

describe('esc', () => {
  it('escapes markup characters and both quote kinds', () => {
    expect(ctx.esc('a"b\'c<d>&')).toBe('a&quot;b&#39;c&lt;d&gt;&amp;');
  });

  it('returns an empty string for empty input', () => {
    expect(ctx.esc('')).toBe('');
    expect(ctx.esc(null)).toBe('');
  });

  it('keeps a hostile title inside the value attribute', () => {
    const title = 'x" autofocus onfocus="alert(1)';
    const html = `<input value="${ctx.esc(title)}">`;
    const attrs = [...html.matchAll(/\s([\w-]+)="([^"]*)"/g)];
    expect(attrs.map((m) => m[1])).toEqual(['value']);
    expect(decode(attrs[0][2])).toBe(title);
  });
});

describe('jsArg', () => {
  it('hands the inline handler exactly the original string', () => {
    const value = 'a\'b"c\\d</x>';
    const html = `<button onclick="f(${ctx.jsArg(value)})">`;
    const m = html.match(/onclick="([^"]*)"/);
    expect(m).not.toBeNull();
    const received = [];
    vm.runInNewContext(decode(m[1]), { f: (v) => received.push(v) });
    expect(received).toEqual([value]);
  });

  it('turns null and undefined into an empty string literal', () => {
    expect(ctx.jsArg(undefined)).toBe('&quot;&quot;');
  });
});
