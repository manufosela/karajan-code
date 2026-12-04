// HU-5365: the audit page. audit.js is a classic script like rag.js, run in a node:vm context inside a wrapper, without #audit-app.
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const read = (name) => readFileSync(fileURLToPath(new URL(`../public/${name}`, import.meta.url)), "utf8");
const load = (extra = {}) => vm.runInContext(`(async () => { ${read("audit.js")}; return { renderAudit, showRun, shortName }; })()`, vm.createContext({ document: { getElementById: () => null }, location: { search: "" }, localStorage: { getItem: () => null }, URLSearchParams, ...extra }));
const REPORT = { at: "2026-12-02T10:00:00.000Z", mode: "full", summary: { critical: 1, medium: 1 }, findings: [
  { dimension: "security", severity: "medium", file: "a.js", line: 3, rule: "r1", description: "<b>x</b>", recommendation: null },
  { dimension: "sonar", severity: "critical", file: "b.js", line: null, rule: "r2", description: "bad", recommendation: "fix it" }] };

describe("audit page (HU-5365)", () => {
  it("is linked from the project nav, uses the board stylesheet and textContent only, and says how to get an audit", () => {
    expect(read("index.html")).toContain('href="/audit.html"');
    expect(read("audit.html")).toMatch(/href="\/styles.css"[\s\S]*src="\/audit.js"/);
    expect(read("audit.js")).not.toContain("innerHTML");
    expect(read("audit.js")).toContain("run kj audit in this project");
  });
  it("groups the findings by severity, critical first, markup staying text", async () => {
    const { ran, counts, groups } = (await load()).renderAudit(REPORT);
    expect(ran).toContain("mode full");
    expect(counts.map((c) => c.n)).toEqual([1, 0, 1, 0, 0]);
    expect(groups.map((g) => g.severity)).toEqual(["critical", "medium"]);
    expect(groups[0].findings[0]).toMatchObject({ head: "sonar · b.js · r2", recommendation: "fix it" });
    expect(groups[1].findings[0]).toMatchObject({ head: "security · a.js:3 · r1", description: "<b>x</b>" });
  });
  it("shows the project's short name, the part after the last underscore", async () => {
    const { shortName } = await load();
    expect(shortName("acme_billing")).toBe("billing");
    expect(shortName("plain")).toBe("plain");
  });
  it("styles the findings with severity classes, list-free markup and the shared select class", () => {
    const css = read("styles.css");
    expect(read("audit.js")).toContain("audit-sev--");
    expect(read("audit.js")).toContain('class: "rag-grid audit-list"');
    expect(css).toMatch(/\.audit-list \{[^}]*list-style: none/);
    expect(css).toMatch(/\.usage-filters select, \.usage-select/);
    expect(css).toMatch(/\.audit-sev--critical \{[^}]*--sev: var\(--color-red\)/);
  });
  const document = { getElementById: () => null, createElement: () => ({ kids: [], setAttribute() {}, append(...c) { this.kids.push(...c); } }) };
  it.each([500, 404])("a run answering %i replaces the old report with the error state", async (status) => {
    const holder = { replaceChildren: vi.fn() };
    await (await load({ fetch: async () => ({ ok: false, status }), document })).showRun(holder, "/api/audit/p/s");
    expect(holder.replaceChildren.mock.calls[0][0].textContent).toBe("This run could not be read.");
  });
  it("a late answer for an earlier selection does not replace the selected run", async () => {
    const late = Promise.withResolvers(), holder = { replaceChildren: vi.fn() }, ok = (mode) => ({ ok: true, json: async () => ({ report: { ...REPORT, mode } }) });
    const { showRun } = await load({ fetch: async (url) => (url.endsWith("/a") ? late.promise : ok("b")), document });
    await Promise.all([showRun(holder, "/api/audit/p/a"), showRun(holder, "/api/audit/p/b").then(() => late.resolve(ok("a")))]);
    expect(holder.replaceChildren).toHaveBeenCalledTimes(1);
    expect(holder.replaceChildren.mock.calls[0][0].kids[0].textContent).toContain("mode b");
  });
});
