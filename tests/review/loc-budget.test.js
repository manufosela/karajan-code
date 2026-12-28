/**
 * KJC-BUG-0205: el presupuesto de PR estaba implementado TRES veces y las tres
 * daban respuestas distintas. En una PR de solo documentacion el gate local
 * avisaba de 234 lineas y el de CI contaba 104; y la plantilla que kj genera
 * para otros proyectos excluia TODOS los .md, incluidos los que instruyen al
 * agente.
 *
 * Las dos reglas, que no son la misma:
 *   generado     = no cuenta, nadie lo escribio
 *   documentacion = no cuenta, racionarla es como se acaba entregando
 *                   funcionalidad que nadie puede descubrir
 * Y la excepcion a la excepcion: los ficheros de reglas para la IA SI cuentan,
 * porque entran en su contexto en cada ejecucion.
 */
import { describe, expect, it } from "vitest";
import { budgetedAdded, budgetedNet, countsTowardBudget, fileBudgets, movedLines, parseNumstat, showSpec, weighedNet } from "../../src/review/loc-budget.js";

// KJC-BUG-0504: `git diff -M --numstat -z`: plain = "a\tr\tpath\0", rename = "a\tr\t\0old\0new\0".
const move = (a, r, from, to) => `${a}\t${r}\t\0${from}\0${to}\0`;

describe("parseNumstat (-z)", () => {
  it("reads plain entries, renames and binaries", () => {
    const raw = `1\t2\ta.js\0${move(0, 0, "src/old.js", "dist/new.js")}-\t-\timg.png\0`;
    expect(parseNumstat(raw).map((r) => [r.from, r.to])).toEqual([["a.js", "a.js"], ["src/old.js", "dist/new.js"], ["img.png", "img.png"]]);
  });
  it("a plain file literally named with an arrow is judged by its literal name", () => {
    const raw = "40\t0\tsrc/a => docs/x.js\0";
    expect(parseNumstat(raw)).toEqual([{ added: 40, removed: 0, from: "src/a => docs/x.js", to: "src/a => docs/x.js" }]);
    expect(budgetedNet(raw)).toEqual({ net: 40, codeNet: 40, testNet: 0, exempt: 0 });
  });
});

describe("renames in the budget", () => {
  it("a move into dist/ or docs/ frees no budget", () => {
    const stat = `${move(300, 300, "src/big.js", "dist/big.js")}${move(300, 300, "notes.md", "docs/notes.md")}`;
    expect(budgetedNet(stat)).toEqual({ net: 0, codeNet: 0, testNet: 0, exempt: 600 });
    expect(budgetedAdded(stat).exempt).toBe(600);
  });
  it("a counted-to-counted rename keeps added - removed, weighed by its language with no line count", () => {
    expect(budgetedNet(move(5, 2, "src/a/x.js", "src/b/x.js"))).toEqual({ net: 3, codeNet: 3, testNet: 0, exempt: 0 });
    expect(weighedNet(move(5, 2, "src/a/x.swift", "src/b/x.swift"))).toMatchObject({ net: 3, codeNet: 3, codeBudget: 1.5, testBudget: 0 });
  });
  it("a pure rename out of an exempt path counts the whole destination", () => {
    const stat = move(0, 0, "dist/notes.js", "src/notes.js");
    expect(budgetedNet(stat, () => 300)).toEqual({ net: 300, codeNet: 300, testNet: 0, exempt: 0 });
    expect(budgetedAdded(stat, () => 300).added).toBe(300);
    expect(() => budgetedNet(stat)).toThrow(/linesOf/);
  });
  it("movedLines reads only the destinations that enter the budget", async () => {
    const stat = `${move(0, 0, "dist/a.js", "src/a.js")}${move(0, 0, "src/b.js", "src/c.js")}`;
    const read = [];
    const linesOf = await movedLines(stat, async (p) => { read.push(p); return "x\ny\n"; });
    expect(read).toEqual(["src/a.js"]);
    expect(linesOf("src/a.js")).toBe(2);
  });
  it("a rename between languages weighs as deleting its source plus adding its destination, unless an end does not count", async () => {
    const sized = async (stat) => weighedNet(stat, await movedLines(stat, async () => "x\n".repeat(300)));
    const js = "375\t0\tsrc/app.js\0";
    const deleteAdd = weighedNet(`0\t300\tsrc/helper.m\x00300\t0\ttests/helper.c\0${js}`);
    expect(deleteAdd).toMatchObject({ codeNet: 75, codeBudget: 225, testBudget: 200 });
    expect(await sized(`${move(0, 0, "src/helper.m", "tests/helper.c")}${js}`)).toEqual(deleteAdd);
    const toJs = move(0, 0, "src/App.swift", "src/App.js");
    expect(await sized(toJs)).toEqual(weighedNet("0\t300\tsrc/App.swift\x00300\t0\tsrc/App.js\0"));
    expect(budgetedNet(toJs)).toEqual({ net: 0, codeNet: 0, testNet: 0, exempt: 0 });
    expect(() => weighedNet(toJs)).toThrow(/linesOf/);
    expect(weighedNet(`${move(0, 0, "dist/a.swift", "src/a.js")}${move(300, 300, "src/b.js", "dist/b.swift")}`, () => 300)).toMatchObject({ codeBudget: 300 });
  });
  it("showSpec reads the index when staged, else the head of the range", () => {
    expect([showSpec(null, "a.js"), showSpec("main...pr", "a.js"), showSpec("main..", "a.js")]).toEqual([":a.js", "pr:a.js", "HEAD:a.js"]);
  });
});

describe("countsTowardBudget", () => {
  it.each([
    "src/app.js",
    "tests/app.test.js",
    "packages/core/src/x.js",
    "scripts/verify-pack.mjs",
    ".github/workflows/kj-quality.yml",
    "apps/landing/public/index.html",
  ])("codigo y config cuentan: %s", (f) => expect(countsTowardBudget(f)).toBe(true));

  it.each([
    "CLAUDE.md",
    "AGENTS.md",
    "GEMINI.md",
    "templates/coder-rules.md",
    "src/templates/review.md",
  ])("los ficheros de reglas para la IA cuentan, a proposito: %s", (f) => expect(countsTowardBudget(f)).toBe(true));

  it.each([
    "apps/landing/docs/src/content/docs/reference/configuration.mdx",
    "apps/landing/docs/src/content/docs/es/handbook/commands/code.mdx",
    "docs/troubleshooting.md",
    "CHANGELOG.md",
    "README.md",
    "README.es.md",
    "CONTRIBUTING.md",
    "MIGRATION-v4.md",
  ])("la documentacion humana no cuenta: %s", (f) => expect(countsTowardBudget(f)).toBe(false));

  it.each([
    "apps/landing/public/docs/index.html",
    "apps/landing/docs/dist/index.html",
    "coverage/lcov-report/index.html",
    "node_modules/x/index.js",
    "package-lock.json",
    "pnpm-lock.yaml",
    "npm-shrinkwrap.json",
    "Cargo.lock",
    "poetry.lock",
    "assets/app.min.js",
    "assets/app.js.map",
    "tests/__snapshots__/a.snap",
    "tests/_diet/fixture.js",
    ".karajan-shared/plans/plan-20261010223554-a1b2.json", // KJC-BUG-0318: kj plan share
  ])("lo generado no cuenta: %s", (f) => expect(countsTowardBudget(f)).toBe(false));

  it.each([
    ".karajan-shared/notes.md",
    ".karajan-shared/plans/helper.js",
    "src/.karajan-shared/plans/x.json",
  ])("solo el plan que escribe kj plan share queda fuera; el resto cuenta: %s", (f) => expect(countsTowardBudget(f)).toBe(true));

  it("nada no cuenta", () => {
    expect(countsTowardBudget("")).toBe(false);
    expect(countsTowardBudget(null)).toBe(false);
  });
});

describe("budgetedAdded", () => {
  const numstat = [
    "40\t2\tsrc/app.js",
    "60\t0\ttests/app.test.js",
    "36\t0\tapps/landing/docs/src/content/docs/reference/configuration.mdx",
    "120\t3\tapps/landing/public/docs/index.html",
    "10\t0\tCLAUDE.md",
    "-\t-\tlogo.png",
  ].join("\n");

  it("suma lo que cuenta y aparta lo que no, diciendo cuanto", () => {
    expect(budgetedAdded(numstat)).toEqual({ added: 110, exempt: 156, testAdded: 60 });
  });

  it("separa los tests que acompanan al cambio: partir jamas separa codigo de sus tests", () => {
    expect(budgetedAdded("30\t0\tsrc/a.js\n70\t0\ttests/a.test.js").testAdded).toBe(70);
  });

  it("un numstat vacio o con binarios no revienta", () => {
    expect(budgetedAdded("")).toEqual({ added: 0, exempt: 0, testAdded: 0 });
    expect(budgetedAdded(null)).toEqual({ added: 0, exempt: 0, testAdded: 0 });
    expect(budgetedAdded("-\t-\ta.png")).toEqual({ added: 0, exempt: 0, testAdded: 0 });
  });

  it("el caso que lo destapo: una PR de solo documentacion no consume presupuesto", () => {
    const docsOnly = [
      "36\t0\tapps/landing/docs/src/content/docs/reference/configuration.mdx",
      "36\t0\tapps/landing/docs/src/content/docs/es/reference/configuration.mdx",
      "13\t0\tapps/landing/docs/src/content/docs/handbook/commands/code.mdx",
      "150\t40\tapps/landing/public/docs/index.html",
    ].join("\n");
    expect(budgetedAdded(docsOnly).added).toBe(0);
  });
});

// KJC-BUG-0208 — el invariante `net_lines_added` de la policy sumaba el numstat
// entero, asi que el mismo diff daba 174 en el presupuesto y 202 en la policy.
describe("budgetedNet (KJC-BUG-0208)", () => {
  const numstat = [
    "40\t10\tsrc/thing.js",
    "30\t0\ttests/thing.test.js",
    "500\t20\tapps/landing/docs/src/content/docs/guides/thing.md",
    "900\t0\tdist/bundle.js",
    "12\t3\tCLAUDE.md",
  ].join("\n");

  it("nets added minus removed over the files that count, and reports the rest as exempt", () => {
    expect(budgetedNet(numstat)).toEqual({ net: 40 - 10 + 30 + 12 - 3, codeNet: 40 - 10 + 12 - 3, testNet: 30, exempt: 500 + 900 });
  });

  // HU-5525: code and tests have their own budgets, so the net is also told apart.
  it("splits the net into code and tests, a test moved or renamed included", () => {
    const stat = `50\t5\ttests/a.test.js\x0020\t0\tsrc/x.spec.js\x00${move(4, 1, "test/a.js", "src/__tests__/a.js")}9\t0\tsrc/b.js\x00`;
    expect(budgetedNet(stat)).toEqual({ net: 77, codeNet: 9, testNet: 68, exempt: 0 });
  });

  it("a file moved between tests and code takes its whole size to the new side and out of the old one", async () => {
    const toCode = move(1, 0, "tests/big.test.js", "src/big.js");
    const toTests = move(0, 2, "src/small.js", "tests/small.test.js");
    const linesOf = await movedLines(`${toCode}${toTests}`, async (p) => (p === "src/big.js" ? "x\n".repeat(301) : "x\n".repeat(8)));
    expect(budgetedNet(toCode, linesOf)).toEqual({ net: 1, codeNet: 301, testNet: -300, exempt: 0 });
    expect(budgetedNet(toTests, linesOf)).toEqual({ net: -2, codeNet: -10, testNet: 8, exempt: 0 });
    expect(() => budgetedNet(toCode)).toThrow(/linesOf/);
    // An end that does not count is no side: a generated fixture enters the code whole, a test moved to dist/ frees nothing.
    expect(budgetedNet(move(0, 0, "tests/_diet/f.js", "src/f.js"), () => 40)).toEqual({ net: 40, codeNet: 40, testNet: 0, exempt: 0 });
    expect(budgetedNet(move(300, 300, "tests/a.test.js", "dist/a.js"))).toEqual({ net: 0, codeNet: 0, testNet: 0, exempt: 300 });
  });

  it("agrees with budgetedAdded on what is exempt, so both surfaces say one thing", () => {
    expect(budgetedNet(numstat).exempt).toBe(budgetedAdded(numstat).exempt);
  });

  it("ignores binary files and blank lines instead of counting them as zero-line text", () => {
    expect(budgetedNet("-\t-\tlogo.png\n\n7\t2\tsrc/a.js")).toEqual({ net: 5, codeNet: 5, testNet: 0, exempt: 0 });
  });
});

describe("fileBudgets (HU-6257)", () => {
  it("reports net lines and language-weighed code and test budgets per counted file, with exempt files at 0", () => {
    const numstat = [
      "40\t10\tsrc/app.js",
      "300\t0\tsrc/App.swift",
      "150\t0\ttests/AppTest.kt",
      "80\t0\tdocs/guide.md",
      "50\t0\tsrc/generated.js",
      "-\t-\tlogo.png",
    ].join("\n");
    expect(fileBudgets(numstat, undefined, new Set(["src/generated.js"]))).toMatchObject([
      { file: "src/app.js", net: 30, code: 30, tests: 0 },
      { file: "src/App.swift", net: 300, code: 150, tests: 0 },
      { file: "tests/AppTest.kt", net: 150, code: 0, tests: 100 },
      { file: "docs/guide.md", net: 0, code: 0, tests: 0 },
      { file: "src/generated.js", net: 0, code: 0, tests: 0 },
    ]);
  });

  it("accounts for renames out of exempt paths, between code and tests, and across languages", async () => {
    const stat = `${move(0, 0, "dist/a.js", "src/a.js")}${move(1, 0, "tests/big.test.js", "src/big.js")}${move(0, 0, "src/helper.m", "tests/helper.c")}`;
    const sizes = { "src/a.js": "x\n".repeat(40), "src/big.js": "x\n".repeat(301), "tests/helper.c": "x\n".repeat(300) };
    const linesOf = await movedLines(stat, async (p) => sizes[p]);
    expect(fileBudgets(stat, linesOf)).toMatchObject([
      { file: "src/a.js", net: 40, code: 40, tests: 0 },
      { file: "src/big.js", net: 1, code: 301, tests: -300 },
      { file: "tests/helper.c", net: 0, code: -150, tests: 200 },
    ]);
  });
});
