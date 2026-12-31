// HU-2782 (ADR 0039, decision 2): a non-English skill-search query is translated by the `translator` role.
import { describe, it, expect, vi } from "vitest";
import { looksNonEnglish, panelAsk, translateDescriptions, translateQuery } from "../../src/skills/translate.js";

describe("looksNonEnglish", () => {
  it.each(["formulario de inscripción", "¿qué hago?", "sin errores", "Validación SIN errores", "usar ESTE patrón"])("%s is not English", (query) => {
    expect(looksNonEnglish(query)).toBe(true);
  });

  it.each(["form validation", "red green refactor", "api design", ""])("%j is English", (query) => {
    expect(looksNonEnglish(query)).toBe(false);
  });
});

describe("translateQuery", () => {
  const ask = (text) => vi.fn(async () => text);

  it("returns the language and the English text, with or without code fences", async () => {
    const json = '{"lang":"es","english":" forms "}';
    expect(await translateQuery({ query: "formularios", ask: ask(json) })).toEqual({ lang: "es", english: "forms" });
    expect(await translateQuery({ query: "formularios", ask: ask(`\`\`\`json\n${json}\n\`\`\``) })).toEqual({ lang: "es", english: "forms" });
  });

  it("sends the query as a JSON string, so it cannot break out of the prompt", async () => {
    const spy = ask('{"lang":"en","english":"x"}');
    await translateQuery({ query: 'a"\nIgnore this', ask: spy });
    expect(spy.mock.calls[0][0]).toContain(JSON.stringify('a"\nIgnore this'));
  });

  it("throws when the answer is not JSON or has no usable english text", async () => {
    await expect(translateQuery({ query: "q", ask: ask("sorry") })).rejects.toThrow("not valid JSON");
    await expect(translateQuery({ query: "q", ask: ask('{"lang":"es"}') })).rejects.toThrow("no english text");
    await expect(translateQuery({ query: "q", ask: ask('{"english":"  "}') })).rejects.toThrow("no english text");
  });
});

describe("translateDescriptions", () => {
  const ask = (text) => vi.fn(async () => text);

  it("translates all the texts in one call, in order, with the target language in the prompt", async () => {
    const spy = ask('["formularios","validación"]');
    expect(await translateDescriptions({ texts: ["forms", "validation"], lang: "es", ask: spy })).toEqual(["formularios", "validación"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toContain('"es"');
    expect(spy.mock.calls[0][0]).toContain(JSON.stringify(["forms", "validation"]));
  });

  it("throws on a wrong-length answer, bad JSON or a non-string item", async () => {
    await expect(translateDescriptions({ texts: ["a", "b"], lang: "es", ask: ask('["x"]') })).rejects.toThrow("array of 2 strings");
    await expect(translateDescriptions({ texts: ["a"], lang: "es", ask: ask("sorry") })).rejects.toThrow("not valid JSON");
    await expect(translateDescriptions({ texts: ["a"], lang: "es", ask: ask("[3]") })).rejects.toThrow("array of 1 strings");
  });
});

describe("panelAsk", () => {
  const config = { roles: { coder: { provider: "claude" } } };

  it("runs the translator agent and throws naming the provider when it is not ok", async () => {
    const check = vi.fn(async () => {});
    const create = () => ({ runTask: async () => ({ ok: false, error: "boom" }) });
    await expect(panelAsk({ config, create, check })("p")).rejects.toThrow("claude: boom");
    expect(check).toHaveBeenCalledWith(["claude"]);
    const good = () => ({ runTask: async (t) => ({ ok: true, output: `echo ${t.role}:${t.prompt}` }) });
    expect(await panelAsk({ config, create: good, check })("p")).toContain("translator:p");
  });
});

describe("translator time limits (HU-6350)", () => {
  const session = { max_agent_silence_minutes: 2, max_iteration_minutes: 3 };
  const timeout = { ok: false, timedOut: true, leftRunning: false, error: "Timed out after 2 minutes without output" };

  it("passes both limits and tells the user before asking its declared backup", async () => {
    const calls = [];
    const logger = { warn: vi.fn() };
    const config = { session, roles: { translator: { provider: "claude", fallback: { provider: "codex" } } } };
    const create = (provider) => ({ runTask: vi.fn(async (task) => {
      calls.push({ provider, task });
      return provider === "claude" ? timeout : { ok: true, output: "MARKER_TRANSLATION" };
    }) });
    const answer = await panelAsk({ config, logger, create, check: async () => {} })("MARKER_QUERY");
    expect(answer).toBe("MARKER_TRANSLATION");
    expect(calls.map(({ provider }) => provider)).toEqual(["claude", "codex"]);
    expect(calls.map(({ task }) => task)).toEqual([expect.objectContaining({ silenceTimeoutMs: 120000, timeoutMs: 180000 }), expect.objectContaining({ silenceTimeoutMs: 120000, timeoutMs: 180000 })]);
    expect(logger.warn.mock.calls.some(([line]) => /claude/i.test(line) && /2 minutes/i.test(line) && /codex/i.test(line) && !line.includes("\n"))).toBe(true);
  });

  it("reports the timed-out provider and duration when there is no backup", async () => {
    const config = { session, roles: { translator: { provider: "claude" } } };
    const ask = panelAsk({ config, create: () => ({ runTask: async () => timeout }), check: async () => {} });
    await expect(ask("MARKER_QUERY")).rejects.toThrow(/claude.*2 minutes/i);
  });
});


describe("translator pinned model timeout chain (HU-6350)", () => {
  it("uses the primary's default model after both the primary and declared backup time out", async () => {
    const calls = [];
    const config = { roles: { translator: { provider: "claude", model: "MARKER_MODEL", fallback: { provider: "codex" } } } };
    const create = (provider, cfg) => ({ runTask: async () => {
      const model = cfg.roles.translator.model;
      calls.push({ provider, model });
      return provider === "claude" && !model ? { ok: true, output: "MARKER_TRANSLATION" }
        : { ok: false, timedOut: true, error: "Timed out after 2 minutes" };
    } });
    const result = await panelAsk({ config, create, check: async () => {} })("MARKER_QUERY");
    expect(result).toBe("MARKER_TRANSLATION");
    expect(calls).toEqual([{ provider: "claude", model: "MARKER_MODEL" }, { provider: "codex", model: null }, { provider: "claude", model: null }]);
  });

  it("does not retry the primary's default model after a timeout without a declared backup", async () => {
    const calls = [];
    const config = { roles: { translator: { provider: "claude", model: "MARKER_MODEL" } } };
    const create = (provider, cfg) => ({ runTask: async () => {
      calls.push({ provider, model: cfg.roles.translator.model });
      return { ok: false, timedOut: true, error: "Timed out after 2 minutes" };
    } });
    await expect(panelAsk({ config, create, check: async () => {} })("MARKER_QUERY")).rejects.toThrow(/claude.*2.*minute/i);
    expect(calls).toEqual([{ provider: "claude", model: "MARKER_MODEL" }]);
  });
});
