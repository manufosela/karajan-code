import { describe, expect, it } from "vitest"; import { parse } from "yaml";
import { noticeRadar, overridingLayer, printModelsNotice, sharedThroughAnchor, withModelLevels } from "../../src/models/model-choices.js";
const LAYERS = [["local", { model_routing: { by_provider: { codex: { deep: "gpt-6.2-sol" } } } }], ["project", parse("tiers: &tiers\n  codex: { deep: gpt-6.2-sol }\nreviewer_model_by_tier:\n  <<: *tiers\n", { merge: true })]]; // a merge key, as loadConfig expands it
const PERSONAL = `# mine\ncoder: codex # pinned\nreviewer_model_by_tier:\n  codex:\n    deep: gpt-6.2-sol # keep\nnote: ${"word ".repeat(20)}end\n`;
describe("model choices (HU-5437)", () => {
  it("names the config above the personal one that sets a level accept would change", () => expect([["trivial", "standard"], ["deep"]].map((levels) => overridingLayer(LAYERS, { agent: "codex", role: "reviewer" }, levels))).toEqual([undefined, "project"]));
  it("never throws nor writes when its home cannot be read", async () => { const lines = []; await printModelsNotice({ home: "\0bad", env: {}, write: (s) => lines.push(s) }); expect(lines).toEqual([]); });
  it("changes only the model entries: comments, long lines and other keys stay as written", () => expect(withModelLevels(PERSONAL, ["reviewer_model_by_tier", "codex"], ["trivial", "standard"], "gpt-6.2-terra")).toBe(PERSONAL.replace("# keep\n", "# keep\n    trivial: gpt-6.2-terra\n    standard: gpt-6.2-terra\n")));
  it("the daily notice's radar asks codex's cache and claude's aliases only, never agy's process", () => expect(Object.keys(noticeRadar({}).agents)).toEqual(["codex", "claude"]));
  it("a role map is shared when it or a map above it is an alias or its anchor is aliased, never for an unused anchor (HU-5460)", () => {
    const keys = ["a", "codex"];
    expect(["a:\n  codex: &t\n    x: 1\nb: *t\n", "t: &t\n  x: 1\na:\n  codex: *t\n", "a: &a\n  codex:\n    x: 1\nb: *a\n", "t: &t\n  codex:\n    x: 1\na: *t\n", "&r\na:\n  codex:\n    x: 1\nb: *r\n", "a:\n  codex: &t\n    x: 1\n", "a: &a\n  codex:\n    x: 1\n", "l: &l v\nm: *l\na:\n  codex:\n    x: 1\n", ""].map((src) => sharedThroughAnchor(src, keys))).toEqual([true, true, true, true, true, false, false, false, false]);
  });
  it("a written model is shared when its anchor is aliased, never when it is an alias, which the write only replaces (HU-5460)", () => {
    const keys = ["a", "codex"];
    expect(["a:\n  codex:\n    x: &m v\nb: *m\n", "m: &m v\na:\n  codex:\n    x: *m\n", "a:\n  codex:\n    x: &m v\n", "a:\n  codex:\n    x: v\n    y: &m w\nb: *m\n"].map((src) => sharedThroughAnchor(src, keys, ["x"]))).toEqual([true, false, false, false]);
  });
});
