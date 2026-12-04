// HU-5365 — audit page: the project's latest kj audit (GET /api/audit/:slug) and its previous runs.
// Report values are data: the DOM is built with textContent only.
const PARAMS = new URLSearchParams(location.search), PROJECT = PARAMS.get("project") || "";
const TOKEN = PARAMS.get("token") || localStorage.getItem("kj_board_token") || "";
const SEVERITIES = ["critical", "high", "medium", "low", "unknown"];
const when = (r) => `${new Date(r.at).toLocaleString()} · mode ${r.mode ?? "?"}`;
const view = (f) => ({ head: [f.dimension, f.file && (f.line ? `${f.file}:${f.line}` : f.file), f.rule].filter(Boolean).join(" · "), description: f.description ?? "", recommendation: f.recommendation ?? "" });
/** A report as plain view data: when/mode, counts and the findings grouped by severity. */
function renderAudit(report) {
  const summary = report.summary ?? {};
  const groups = SEVERITIES.map((severity) => ({ severity, findings: (report.findings ?? []).filter((f) => f.severity === severity).map(view) }));
  const health = summary.overallHealth ? ` · health ${summary.overallHealth}` : "";
  return { ran: `Ran ${when(report)}${health}`,
    counts: SEVERITIES.map((severity) => ({ severity, n: summary[severity] ?? 0 })), groups: groups.filter((g) => g.findings.length) };
}
function el(tag, text, attrs = {}, children = []) {
  const node = Object.assign(document.createElement(tag), text === undefined ? {} : { textContent: text });
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}
/** The severity colour class; the severity word stays in the text, so colour is never the only signal. */
const sevClass = (severity) => `audit-sev audit-sev--${severity}`;
function reportSection(report) {
  const { ran, counts, groups } = renderAudit(report);
  const item = (severity) => (f) => el("li", undefined, { class: `rag-card ${sevClass(severity)}` }, [el("strong", f.head), el("p", f.description),
    ...(f.recommendation ? [el("p", `Recommendation: ${f.recommendation}`, { class: "rag-stat-sub" })] : [])]);
  return el("section", undefined, {}, [el("p", ran),
    el("ul", undefined, { class: "rag-grid audit-list", "aria-label": "Findings by severity" }, counts.map((c) => el("li", `${c.severity}: ${c.n}`, { class: `rag-card ${sevClass(c.severity)}` }))),
    ...groups.flatMap((g) => [el("h3", `${g.severity} (${g.findings.length})`, { class: `audit-group ${sevClass(g.severity)}` }), el("ul", undefined, { class: "rag-grid audit-list" }, g.findings.map(item(g.severity)))])]);
}
/** The project's short name: the slug after its last underscore. */
const shortName = (slug) => slug.slice(slug.lastIndexOf("_") + 1);
/** The JSON of a board API call; null on 404 (no audit), an error on any other failure. */
const getJson = (url) => fetch(url, { headers: TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {} }).then((r) => {
  if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
  return r.status === 404 ? null : r.json();
});

/** One run under the selector; a failed read (error or 404) shows the error state. Only the current selection renders. */
let selection = 0;
const showRun = (holder, url) => {
  selection += 1;
  const id = selection;
  return getJson(url).then((data) => reportSection(data.report))
    .catch(() => el("p", "This run could not be read.", { class: "rag-card rag-card--error" })).then((node) => id === selection && holder.replaceChildren(node));
};
async function load() {
  const app = document.getElementById("audit-app");
  const base = `/api/audit/${encodeURIComponent(PROJECT)}`;
  if (!PROJECT) return app.replaceChildren(el("p", "Open this page from a project on the board.", { class: "rag-empty" }));
  const data = await getJson(base);
  if (!data) return app.replaceChildren(el("h2", "Audit"), el("p", "No audit yet: run kj audit in this project.", { class: "rag-empty" }));
  const holder = el("div", undefined, {}, [reportSection(data.latest)]);
  const select = el("select", undefined, { id: "audit-run", class: "usage-select" }, data.runs.map((r) => el("option", when(r), { value: r.stamp })));
  select.addEventListener("change", () => showRun(holder, `${base}/${encodeURIComponent(select.value)}`));
  app.replaceChildren(el("h2", `Audit · ${shortName(PROJECT)}`, { title: PROJECT }),el("p", undefined, {}, [el("label", "Run ", { for: "audit-run" }), select]), holder);
}
/** Classic script like rag.js: the page loads with a plain call, and a failed load shows the error state. */
const showError = (e) => document.getElementById("audit-app").replaceChildren(el("p", `Error: ${e.message}`, { class: "rag-card rag-card--error" }));
if (document.getElementById("audit-app")) load().catch(showError);
