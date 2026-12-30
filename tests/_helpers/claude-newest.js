let newest;
try {
  ({ CLAUDE_NEWEST: newest } = await import("../../src/models/claude-newest.js"));
} catch (error) {
  const missingTarget = error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes("claude-newest.js");
  const viteMissingTarget = /Cannot find module .*claude-newest\.js/.test(error.message);
  if (!missingTarget && !viteMissingTarget) throw error;
  newest = {};
}

export const CLAUDE_NEWEST = newest;
