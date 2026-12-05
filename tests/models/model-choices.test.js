import { describe, expect, it } from "vitest"; import { parse } from "yaml";
import { noticeRadar, overridingLayer, printModelsNotice, withModelLevels } from "../../src/models/model-choices.js";
const LAYERS = [["local", { model_routing: { by_provider: { codex: { deep: "gpt-6.2-sol" } } } }], ["project", parse("tiers: &tiers\n  codex: { deep: gpt-6.2-sol }\nreviewer_model_by_tier:\n  <<: *tiers\n", { merge: true })]]; // a merge key, as loadConfig expands it
const PERSONAL = `# mine\ncoder: codex # pinned\nreviewer_model_by_tier:\n  codex:\n    deep: gpt-6.2-sol # keep\nnote: ${"word ".repeat(20)}end\n`;
describe("model choices (HU-5437)", () => {
  it("names the config above the personal one that sets a level accept would change", () => expect([["trivial", "standard"], ["deep"]].map((levels) => overridingLayer(LAYERS, { agent: "codex", role: "reviewer" }, levels))).toEqual([undefined, "project"]));
  it("never throws nor writes when its home cannot be read", async () => { const lines = []; await printModelsNotice({ home: "\0bad", env: {}, write: (s) => lines.push(s) }); expect(lines).toEqual([]); });
  it("changes only the model entries: comments, long lines and other keys stay as written", () => expect(withModelLevels(PERSONAL, ["reviewer_model_by_tier", "codex"], ["trivial", "standard"], "gpt-6.2-terra")).toBe(PERSONAL.replace("# keep\n", "# keep\n    trivial: gpt-6.2-terra\n    standard: gpt-6.2-terra\n")));
  it("the daily notice's radar asks codex's cache and claude's aliases only, never agy's process", () => expect(Object.keys(noticeRadar({}).agents)).toEqual(["codex", "claude"]));
});
