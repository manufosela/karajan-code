/**
 * HU-6328: the newest Claude model of each family, the only place in kj that writes their full ids.
 * Checked on 2026-12-30 by asking the claude CLI for each one by its name. The CLI's aliases are not enough: on Claude
 * Code 2.1.358 `--model opus` answered with an older opus than the newest one the account has.
 */
export const CLAUDE_NEWEST = Object.freeze({
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
});

/** HU-6329: the CLI alias of the family a newest id belongs to, for an account that lacks that id; null for any other model. */
export const claudeAlias = (model) => Object.keys(CLAUDE_NEWEST).find((family) => CLAUDE_NEWEST[family] === model) ?? null;
