import { describe, it, expect } from "vitest";
import { buildAuditPrompt } from "../../src/prompts/audit.js";

// HU-5869 (ADR 0088): the security dimension carries a fixed checklist, for --security and the full audit alike.
const securitySection = (prompt) => {
  const start = prompt.indexOf("## Security Analysis");
  const next = prompt.indexOf("\n## ", start + 1);
  return prompt.slice(start, next === -1 ? undefined : next);
};

describe("security dimension checklist", () => {
  const checklist = [
    /Trace every input \(route params, query strings, headers, request bodies, and text from outside such as issue or card titles\) to every sink/,
    /process execution \(exec, execSync, spawn with a shell\), file paths, HTML \(innerHTML, template strings, inline event handlers\)/,
    /Report each path that reaches a sink unsanitized/,
    /Routes that change state or launch processes on GET/,
    /checks the request origin \(Origin \/ Sec-Fetch-Site\)/,
    /Escaping functions: does each escape the characters of the context it writes into \(quotes in attributes and inline handlers, not only `<` and `>`\)/,
    /Ids or names that build a file path: are `\.\.`, `\/`, `\\` and their encoded forms \(`%2F`\) rejected/,
  ];

  it.each([
    ["the security-only audit", { task: "t", dimensions: ["security"] }],
    ["the full audit", { task: "t" }],
  ])("is in the security section of %s", (_name, input) => {
    const section = securitySection(buildAuditPrompt(input));
    for (const line of checklist) expect(section).toMatch(line);
  });

  it("keeps the existing checks", () => {
    const section = securitySection(buildAuditPrompt({ task: "t" }));
    expect(section).toContain("- Hardcoded secrets, API keys, tokens in source code");
    expect(section).toContain("- Command injection (exec, spawn with user input)");
    expect(section).toContain("- Authentication/authorization gaps");
  });
});
