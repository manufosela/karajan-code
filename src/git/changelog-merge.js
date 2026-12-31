/**
 * HU-6355: a CHANGELOG where each side only added entries holds no decision: the base's text stays as it is and the
 * branch's entries go in under their own version and section. Unreleased stays Unreleased, whatever the base published.
 */
const VERSION = /^##\s/;
const SECTION = /^###\s/;
const HEADING = /^###?\s/;
const BULLET = /^(?:[-*+]|\d+[.)])\s/;
const UNRELEASED = /^##\s+\[?unreleased/i;

/** A changelog in lines, each together with the indented ones below it, blanks between them included: an entry is one line, whole. */
export const linesOf = (text) => text.split(/\n(?!\s*[^\S\n]\S)/);

/** Each line with the version and section it sits under. */
function located(lines) {
  let [version, section] = ["", null];
  return lines.map((text) => {
    if (VERSION.test(text)) [version, section] = [UNRELEASED.test(text) ? "unreleased" : text, null];
    else if (SECTION.test(text)) section = text;
    return { text, version, section };
  });
}

/** The entries at the `added` indexes of `lines`, with no blank line at their end, each with the one its section had before it, or the text above them all. */
export function addedEntries(lines, added) {
  const entries = [];
  let [after, open] = [null, null];
  for (const [i, { text, version, section }] of located(lines).entries()) {
    if (HEADING.test(text)) [after, open] = [null, null];
    else if (text.trim() && !added.has(i)) [after, open] = [after && !BULLET.test(text) ? after : text, null];
    else if (open || text.trim()) {
      if (!open || BULLET.test(text)) {
        open = { version, section, after, lines: [] };
        entries.push(open);
      }
      open.lines.push(text);
    }
  }
  return entries.map((entry) => ({ ...entry, lines: entry.lines.slice(0, entry.lines.findLastIndex((line) => line.trim()) + 1) }));
}

/** The headings at the `added` indexes of `lines` with none of the added entries below them, each as an entry whose one line is the heading. */
export function bareHeadings(lines, added) {
  const entries = addedEntries(lines, added);
  const bare = ({ version, section }) => !entries.some((entry) => entry.version === version && (section === null || entry.section === section));
  return located(lines).filter((row, i) => added.has(i) && HEADING.test(row.text) && bare(row))
    .map(({ text, version, section }) => ({ version, section, after: null, lines: [text] }));
}

/** Whether `lines` hold an entry whole, under its own version and section. */
export const holds = (lines, entry) => located(lines).some((row, i) =>
  row.version === entry.version && row.section === entry.section && entry.lines.every((line, j) => lines[i + j] === line));

/** [start, end) of a version in `lines`, or of one section of it (null: what comes before the first); `end` is 0 when it is not there. */
function blockOf(lines, version, section) {
  const rows = located(lines);
  const inside = (row) => row.version === version && (section === undefined || row.section === section);
  return [rows.findIndex(inside), rows.findLastIndex(inside) + 1];
}

/** Where a group goes inside its section: on top, below the whole entry it followed, or below them all when that one is not there. */
function position(lines, [start, end], after) {
  const top = lines[start + 1]?.trim() === "" ? start + 2 : start + 1;
  if (after === null) return top;
  const at = lines.indexOf(after, start);
  let next = at < 0 || at >= end ? end : at + 1;
  while (next < end && !BULLET.test(lines[next])) next += 1;
  while (next > top && !lines[next - 1].trim()) next -= 1;
  return next;
}

/** Puts one group of entries in `lines`, with the Unreleased or the section it lacks; false when it has no such version. */
function place(lines, { version, section, after, entries }) {
  if (version === "unreleased" && !blockOf(lines, version)[1]) {
    const first = lines.findIndex((line) => VERSION.test(line));
    lines.splice(first < 0 ? lines.length : first, 0, "## [Unreleased]", "");
  }
  const [, end] = blockOf(lines, version);
  const found = blockOf(lines, version, section);
  const at = found[1] && position(lines, found, after);
  if (at) lines.splice(at, 0, ...entries, ...(at === found[1] && !lines[at - 1].trim() ? [""] : []));
  else if (end) lines.splice(end, 0, ...(lines[end - 1].trim() ? [""] : []), section, "", ...entries, "");
  return end > 0;
}

/** `base` with `entries`, but those it brought itself (`known`) to the same section; null when one has no place in it, or only adds text to one that was there. */
export function insertEntries(base, entries, known) {
  const own = entries.filter((entry) => !known.has(entry.lines[0]) || !holds(base, entry));
  if (own.some((entry) => BULLET.test(entry.after) && !BULLET.test(entry.lines[0]))) return null;
  const groups = Map.groupBy(own, ({ version, section, after }) => JSON.stringify([version, section, after]));
  const lines = [...base];
  for (const group of groups.values()) if (!place(lines, { ...group[0], entries: group.flatMap((entry) => entry.lines) })) return null;
  return lines;
}

/** True when an entry the branch added under Unreleased sits elsewhere in `merged`, another section included. */
export const leftUnreleased = (merged, entries) => entries.some((entry) => entry.version === "unreleased" && !holds(merged, entry));

/** True when an added line is the heading of a published version: a new Unreleased is none. */
export const publishesVersion = (lines, added) => [...added].some((i) => VERSION.test(lines[i]) && !UNRELEASED.test(lines[i]));
