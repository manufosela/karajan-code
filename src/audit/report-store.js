// HU-5363: every kj audit keeps its report in the project (.karajan/audit-reports), md + structured json.
import path from "node:path";
import fs from "node:fs/promises";

export const KEEP_REPORTS = 20;
const REPORT_NAME = /^(audit-.+)\.(md|json)$/;

/** The md/json pair of one run, named after its ISO timestamp. */
export function reportPaths(projectDir, at) {
  const dir = path.join(projectDir, ".karajan", "audit-reports");
  const base = `audit-${at.replaceAll(/[:.]/g, "-")}`;
  return { dir, md: path.join(dir, `${base}.md`), json: path.join(dir, `${base}.json`) };
}

const SEVERITY = { BLOCKER: "critical", CRITICAL: "critical", HIGH: "high", MAJOR: "high", ERROR: "high",
  MEDIUM: "medium", MODERATE: "medium", MINOR: "medium", WARNING: "medium", LOW: "low", INFO: "low" };
/** Missing or unrecognized severities stay "unknown": never silently downgraded to low. */
const normalizeSeverity = (s) => SEVERITY[String(s ?? "").toUpperCase()] ?? "unknown";
/** The normalized severity, plus the original as rawSeverity when it differs. */
const severityOf = (raw, severity = normalizeSeverity(raw)) => (raw == null || raw === severity ? { severity } : { severity, rawSeverity: String(raw) });
const finding = (dimension, f) => ({ dimension, ...severityOf(f.severity), file: f.file ?? null, line: f.line ?? null, rule: f.rule ?? null, description: f.description ?? "", recommendation: f.recommendation ?? null });

const osvFinding = (v) => ({ severity: v.severity, file: v.package ? `${v.package}@${v.version || "?"}` : null, rule: v.id, description: v.summary, recommendation: v.fixed ? `Upgrade to ${v.fixed}` : null });
const issueFinding = (i) => ({ ...i, file: i.component ?? i.path, description: i.message });
const cycleFinding = ({ cycle = [], ...c }) => ({ ...c, file: cycle[0], description: cycle.join(" -> ") });
const deadExportFinding = (d) => ({ ...d, file: d.path ?? d.component, description: d.name });
const pkgFinding = (rule) => (p) => ({ file: `${p.name}@${p.version}`, rule, description: rule });

/** Every section the markdown report prints as findings: section -> its raw findings (inventories excluded). */
const DETERMINISTIC_SECTIONS = {
  sonar: (ctx) => (ctx.sonarFindings?.issues || []).map(issueFinding),
  osv: (ctx) => (ctx.osvFindings?.vulnerabilities || []).map(osvFinding),
  semgrep: (ctx) => (ctx.semgrepFindings?.findings || []).map((f) => ({ ...f, description: f.message })),
  infra: (ctx) => (ctx.infraFindings?.findings || []).map((f) => ({ ...f, description: f.message, recommendation: f.guideline })),
  npmSignatures: ({ npmSignatures: n }) => [...(n?.invalid || []).map(pkgFinding("invalid-signature")), ...(n?.missing || []).map(pkgFinding("missing-signature"))],
  circularDeps: (ctx) => (ctx.circularDeps?.cycles || []).map(cycleFinding),
  deadExports: ({ deadExports: d }) => [...(d?.exports || []).map(deadExportFinding), ...(d?.files || []).map(issueFinding)],
  injection: (ctx) => (ctx.injectionFindings?.findings || []).map((f) => ({ ...f, rule: f.type, description: f.pattern })),
  aiSlop: (ctx) => (ctx.aiSlop?.worst || []).map((f) => ({ file: f.path, line: f.line, rule: f.category, description: f.snippet })),
  envKeys: ({ envKeys: e }) => [...(e?.incomplete || []).map((i) => ({ severity: "HIGH", ...i, rule: "incomplete-migration", description: `reads ${i.key}, never ${i.successor}` })),
    ...(e?.divergent || []).map((d) => ({ severity: "MEDIUM", rule: `divergent-${d.kind}`, description: `${d.key} resolved ${d.rules.length} ways` }))],
};

const deterministicFindings = (ctx) => Object.entries(DETERMINISTIC_SECTIONS).flatMap(([dimension, raw]) => raw(ctx).map((f) => finding(dimension, f)));
const llmFindings = (parsed) => Object.entries(parsed.dimensions || {}).flatMap(([dim, d]) => (d?.findings || []).map((f) => finding(dim, f)));
const countBySeverity = (findings) => findings.reduce((c, f) => ({ ...c, [f.severity]: c[f.severity] + 1 }), { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 });
/** A tool result the LLM repeated: same file, line (null, undefined and 0 alike) and rule (lower-cased, "<tool>:" prefix dropped). */
const overlapKey = (f) => (f.file && f.rule ? `${f.file}|${f.line || "-"}|${String(f.rule).toLowerCase().replace(/^[\w-]+:/, "")}` : null);

/** The structured report: every deterministic finding plus the LLM ones; an LLM repeat of a tool result is dropped, the tool's kept. */
export function toStructured({ at, gitSha, mode, parsed = null, deterministic = null }) {
  const tool = deterministicFindings(deterministic || {});
  const repeated = new Set(tool.map(overlapKey).filter(Boolean));
  const findings = [...(parsed?.dimensions ? llmFindings(parsed) : []).filter((f) => !repeated.has(overlapKey(f))), ...tool];
  const summary = { overallHealth: parsed?.summary?.overallHealth ?? null, ...countBySeverity(findings) };
  // HU-5367: what the AI actually reviewed; mode "full" alone does not prove a design review ran.
  const reviewed = parsed?.reviewed ?? [];
  return { at, gitSha, mode, reviewed, summary, findings };
}

const basesNewestFirst = (names) => [...new Set(names.map((n) => REPORT_NAME.exec(n)?.[1]).filter(Boolean))].toSorted().toReversed();
/** The report files to delete so only the newest `keep` pairs remain, plus the `protect`ed bases (HU-5366, HU-5367). */
export function prune(names, keep = KEEP_REPORTS, protect = new Set()) {
  const reports = names.filter((n) => REPORT_NAME.test(n));
  const stale = new Set(basesNewestFirst(reports).slice(keep).filter((b) => !protect.has(b)));
  return reports.filter((n) => stale.has(REPORT_NAME.exec(n)[1]));
}

/** A full audit whose AI review covered `dimension` (HU-5398). Retention and the Steward share it (HU-5367). */
export const reviewsDimension = (report, dimension) => report?.mode === "full" && Array.isArray(report.reviewed) && report.reviewed.includes(dimension);
export const isDesignReview = (report) => reviewsDimension(report, "design");
/** The dimensions the Steward compares between audits (HU-5398); retention keeps two reviews of each. */
export const TRACKED_DIMENSIONS = Object.freeze(["design", "architecture"]);
const REVIEWS_KEPT_PER_DIMENSION = 2;
/** An unreadable or malformed json is neither full nor design-reviewed: it proves nothing ran. */
const readReport = (dir, base) => fs.readFile(path.join(dir, `${base}.json`), "utf8").then((t) => JSON.parse(t) ?? {}).catch(() => ({}));
/** The bases retention keeps: the newest full report (the monthly audit) and the two newest reviews of each tracked dimension (the Steward). */
async function protectedBases(dir, names) {
  let full = null;
  const reviews = new Map(TRACKED_DIMENSIONS.map((d) => [d, []]));
  const complete = () => full && [...reviews.values()].every((kept) => kept.length >= REVIEWS_KEPT_PER_DIMENSION);
  for (const base of basesNewestFirst(names)) {
    const report = await readReport(dir, base);
    full ??= report.mode === "full" ? base : null;
    for (const [dimension, kept] of reviews) {
      if (kept.length < REVIEWS_KEPT_PER_DIMENSION && reviewsDimension(report, dimension)) kept.push(base);
    }
    if (complete()) break;
  }
  return new Set([full, ...[...reviews.values()].flat()].filter(Boolean));
}

/** Writes the pair, prunes the older ones, and returns the paths. */
export async function keepReport({ projectDir, at, markdown, structured }) {
  const paths = reportPaths(projectDir, at);
  await fs.mkdir(paths.dir, { recursive: true });
  await Promise.all([fs.writeFile(paths.md, markdown, "utf8"), fs.writeFile(paths.json, `${JSON.stringify(structured, null, 2)}\n`, "utf8")]);
  const names = await fs.readdir(paths.dir);
  for (const name of prune(names, KEEP_REPORTS, await protectedBases(paths.dir, names))) await fs.rm(path.join(paths.dir, name), { force: true });
  return paths;
}
