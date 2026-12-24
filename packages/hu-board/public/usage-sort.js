// HU-6001: sorting of the usage table. Pure functions, so the page and its tests share them.
// A row missing the sorted figure goes last whichever the direction; ties keep the server order.
const DAY_MS = 86_400_000;

/** The folder name the table shows for a project path. */
export const folder = (project) => project.split(/[\\/]/).findLast(Boolean) ?? project;

/** The Monday an ISO week starts on, in UTC milliseconds. */
function isoWeekStart(year, week) {
  const jan4 = Date.UTC(year, 0, 4);
  const mondayOfWeek1 = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS;
  return mondayOfWeek1 + (week - 1) * DAY_MS * 7;
}

/** When a period (YYYY, YYYY-MM, YYYY-Www or YYYY-MM-DD) starts; null when it is not a date. */
export function periodStart(period) {
  const text = String(period ?? "");
  const week = /^(\d{4})-W(\d{2})$/.exec(text);
  if (week) return isoWeekStart(Number(week[1]), Number(week[2]));
  const date = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(text);
  if (!date) return null;
  return Date.UTC(Number(date[1]), Number(date[2] ?? 1) - 1, Number(date[3] ?? 1));
}

const linesTotal = (r) => (r.linesAdded == null && r.linesRemoved == null ? null : (r.linesAdded ?? 0) + (r.linesRemoved ?? 0));
const figure = (key) => (r) => r[key] ?? null;

export const COLUMNS = [
  { key: "period", label: "Period", type: "text", value: (r) => periodStart(r.period) },
  { key: "project", label: "Project", type: "text", value: (r) => (r.project == null ? null : folder(r.project)) },
  { key: "account", label: "Account", type: "text", value: (r) => r.account ?? "default login" },
  { key: "calls", label: "Calls", type: "number", value: figure("calls") },
  { key: "tokensIn", label: "Tokens in", type: "number", value: figure("tokensIn") },
  { key: "tokensOut", label: "Tokens out", type: "number", value: figure("tokensOut") },
  { key: "cachedTokens", label: "Cached", type: "number", value: figure("cachedTokens") },
  { key: "costUsd", label: "Cost (est.)", type: "number", value: figure("costUsd") },
  { key: "durationMs", label: "Time", type: "number", value: figure("durationMs") },
  { key: "lines", label: "Lines", type: "number", value: linesTotal },
];

const columnOf = (key) => COLUMNS.find((c) => c.key === key);
const compareValues = (a, b) => (typeof a === "string" ? a.localeCompare(b) : a - b);

/** The rows in the order `sort` ({key, dir}) asks for; a copy in server order when there is none. */
export function sortRows(rows, sort) {
  const column = sort && columnOf(sort.key);
  if (!column) return [...rows];
  const sign = sort.dir === "desc" ? -1 : 1;
  return rows.toSorted((ra, rb) => {
    const a = column.value(ra);
    const b = column.value(rb);
    if (a === null || b === null) return (a === null) - (b === null);
    return sign * compareValues(a, b);
  });
}

/** The sort after clicking `key`: the same column flips, a new one starts text ascending, numbers descending. */
export function nextSort(sort, key) {
  if (sort?.key === key) return { key, dir: sort.dir === "asc" ? "desc" : "asc" };
  return { key, dir: columnOf(key)?.type === "number" ? "desc" : "asc" };
}

function headerCell(column, sort) {
  const dir = sort?.key === column.key ? sort.dir : null;
  const aria = { asc: "ascending", desc: "descending" }[dir] ?? "none";
  const glyph = { asc: "▲", desc: "▼" }[dir];
  const arrow = glyph ? ` <span class="usage-sort__arrow" aria-hidden="true">${glyph}</span>` : "";
  return `<th scope="col" aria-sort="${aria}"><button type="button" class="usage-sort" data-sort-key="${column.key}">${column.label}${arrow}</button></th>`;
}

/** The header row of the usage table, each column a button that sorts by it. */
export function headerRow(sort) {
  return `<tr>${COLUMNS.map((c) => headerCell(c, sort)).join("")}</tr>`;
}
