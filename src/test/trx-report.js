// HU-5609: `dotnet test` with the TRX logger: which project and classes to run, and what each test did. Pure: nothing runs here.
import { basename, dirname, join } from "node:path";
import { attributes, decode } from "./junit-report.js";

const ATTRS = String.raw`(?:\s+[\w:.-]+="[^"]*")*`;
const elements = (name, xml) => [...xml.matchAll(new RegExp(String.raw`<${name}\b(${ATTRS})\s*(?:/>|>([\s\S]*?)</${name}>)`, "g"))]
  .map(([, attrs, body = ""]) => ({ ...attributes(attrs), body }));

const textOf = (tag, body) => decode(new RegExp(String.raw`<${tag}>([\s\S]*?)</${tag}>`).exec(body)?.[1] ?? "");

/** The report's results as { className, name, outcome, message, stack }, each joined to its definition by testId. */
export function readTrx(text) {
  const methods = new Map(elements("UnitTest", text).map(({ id, body }) => [id, elements("TestMethod", body)[0]]));
  return elements("UnitTestResult", text).map(({ testId, outcome, body }) => {
    const { className = "", name = "" } = methods.get(testId) ?? {};
    return { className, name, outcome, message: textOf("Message", body), stack: textOf("StackTrace", body) };
  });
}

// xUnit logs each failed test as an `Error` RunInfo: that one says nothing about the run
const XUNIT_FAILED_TEST = /^\[xUnit\.net [\d:.]+\]\s.*\[FAIL\]$/;

/** The first line of the report's first `Error` RunInfo (why a framework's run did not complete), else null. */
export function trxRunError(text) {
  const errors = elements("RunInfo", text).filter(({ outcome }) => outcome === "Error").map(({ body }) => textOf("Text", body).split(/\r?\n/)[0]);
  return errors.find((line) => !XUNIT_FAILED_TEST.test(line)) ?? null;
}

const TAG_ATTRS = String.raw`((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*`;
const FRAMEWORK_ELEMENT = new RegExp(String.raw`<(TargetFrameworks?)\b${TAG_ATTRS}(?:/>|>([^<]*)</\1>)`, "g");
const GROUP_TAG = new RegExp(String.raw`</?PropertyGroup\b${TAG_ATTRS}/?>`, "g");
const CONDITION = /\sCondition\s*=/;

/** The frameworks a project file declares. [] when it declares none (inherited from Directory.Build.props) or when
 * only MSBuild could tell which: a property reference, several declarations or a `Condition`. */
export function targetFrameworks(xml) {
  const code = xml.replaceAll(/<!--[\s\S]*?-->/g, "");
  const found = [...code.matchAll(FRAMEWORK_ELEMENT)];
  if (found.length !== 1) return [];
  const [{ 2: attrs, 3: value = "", index }] = found;
  const group = [...code.slice(0, index).matchAll(GROUP_TAG)].at(-1)?.[1] ?? "";
  if (value.includes("$(") || CONDITION.test(attrs) || CONDITION.test(group)) return [];
  return decode(value).split(";").map((name) => name.trim()).filter(Boolean);
}

// One left-to-right pass: whichever comment or literal opens first swallows the delimiters inside it.
const NOT_CODE = new RegExp([
  /\/\*[\s\S]*?\*\//, // block comment
  /\/\/[^\n]*/, // line comment
  /#[^\n]*/, // preprocessor line
  /"""[\s\S]*?"""/, // raw string
  /(?:@\$?|\$@)"(?:[^"]|"")*"/, // verbatim string
  /"[^"\\\n]*(?:\\.[^"\\\n]*)*"/, // string
  /'[^'\\\n]*(?:\\.[^'\\\n]*)*'/, // char
].map((part) => part.source).join("|"), "g");
const TOKEN = /\bnamespace\s+([\w.]+)\s*([;{])|\b(partial\s+)?class\s+(\w+)|[{}]/g;

/** The full names of the top-level classes a C# file declares, and apart those of every `partial class` in it. */
export function csharpDeclarations(source) {
  const open = []; // one entry per open brace: its namespace, else null
  let fileScoped = null;
  const classes = [];
  const partials = [];
  for (const [token, namespace, end, partial, name] of source.replaceAll(NOT_CODE, " ").matchAll(TOKEN)) {
    if (end === ";") fileScoped = namespace;
    else if (namespace) open.push(namespace);
    else if (token === "{") open.push(null);
    else if (token === "}") open.pop();
    else if (name !== "where") { // `where T : class where U : ...` is a constraint, no class
      const fullName = [fileScoped, ...open, name].filter(Boolean).join(".");
      if (partial) partials.push(fullName);
      if (!open.includes(null)) classes.push(fullName);
    }
  }
  return { classes, partials };
}
export const csharpClasses = (source) => csharpDeclarations(source).classes;

/** The file's project, as `dotnet` finds one: the only .csproj of the nearest directory holding any, up to the root.
 * Several there leave it without one, and `reason` says so. */
export function testProject(list, file) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const names = list(dir).filter((name) => name.endsWith(".csproj")).toSorted();
    if (names.length > 1) return { project: null, reason: `${dir} holds several .csproj files (${names.join(", ")}), kj cannot tell which one builds ${file}` };
    if (names.length) return { project: join(dir, names[0]) };
    if (dir === ".") return { project: null };
  }
}
export const noTestProject = (file, reason = `kj found no .csproj in the directories of ${file}`) => reason;

// the failure messages follow the UI language
const DOTNET_ENV = { DOTNET_CLI_UI_LANGUAGE: "en-US", VSLANG: "1033", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" };

/** `dotnet test` on the first file's test project, filtered to the classes of its files, `tests` giving each file's
 * project, classes and first partial class, and `frameworks` those the project declares; else null. */
export function dotnetRunner(list, source, files, reportFile) {
  const found = files.map((file) => {
    const { classes, partials } = csharpDeclarations(source(file));
    return [file, { ...testProject(list, file), classes, partial: partials[0] }];
  });
  const { project } = found[0][1];
  if (!project) return null;
  const classes = new Set(found.filter(([, t]) => t.project === project).flatMap(([, t]) => t.classes));
  const filter = [...classes].map((name) => `FullyQualifiedName~${name}.`).join("|");
  const args = ["test", project.startsWith("-") ? `./${project}` : project, "--nologo", "--filter", filter, "--logger", `trx;LogFilePrefix=${basename(reportFile)}`, "--results-directory", dirname(reportFile)];
  const frameworks = targetFrameworks(source(project));
  return { name: "dotnet", command: "dotnet", args, env: DOTNET_ENV, tests: Object.fromEntries(found), ...(frameworks.length && { frameworks }) };
}
