// HU-6182: a finding with no category that only says authoritative (or authoritatively / non-authoritative) is not security.
import { describe, expect, it } from "vitest";
import { securityReason } from "../../src/review/solomon-arbitration.js";

describe("HU-6182: securityReason treats authoritative words as non-security while preserving auth and other security terms", () => {
  it.each([
    ["missing category, authoritative in id and description", { id: "authoritative-model", description: "Treat it as authoritative" }],
    ["null category, authoritatively in id and description", { category: null, id: "authoritatively", description: "Resolved authoritatively by default" }],
    ["blank category, non-authoritative in id and description", { category: "   ", id: "non-authoritative", description: "Marked as non-authoritative source" }],
    ["empty category, Authoritative in description", { category: "", id: "F1", description: "Use the Authoritative specification" }],
    ["missing category, PR #6178 thread text in description", { id: "F1", description: "treat it as an authoritative historical model" }],
    ["null category, PR #6178 thread text in id", { category: null, id: "treat it as an authoritative historical model", description: "See context" }],
    ["missing category, non-authoritative in description", { id: "F1", description: "This cache is non-authoritative" }],
    ["missing category, authoritatively in description", { id: "F1", description: "Cannot authoritatively determine order" }],
  ])("returns null for uncategorized finding naming only authoritative terms (%s)", (_label, issue) => {
    expect(securityReason(issue)).toBeNull();
  });

  it.each([
    "auth",
    "authn",
    "authz",
    "OAuth",
    "authentication",
    "authenticated",
    "authorization",
    "authorize",
    "unauthorized",
    "authority",
    "authorities",
    "authToken",
    "requireAuth",
  ])("still returns a reason for uncategorized finding containing %s", (term) => {
    expect(securityReason({ id: "F1", description: `Missing check around ${term} handler` })).toMatch(/^matches "/);
    expect(securityReason({ category: null, id: term, description: "Check missing" })).toMatch(/^matches "/);
  });

  it.each([
    ["authoritative authToken", { id: "F1", description: "authoritative authToken check missing" }],
    ["authoritative password", { category: null, id: "F1", description: "authoritative password store" }],
    ["authoritative authorization", { category: "", id: "authoritative", description: "needs authoritative authorization" }],
    ["authoritative token leak", { id: "F1", description: "authoritative source has token leak" }],
  ])("still returns a reason when authoritative text also includes a security word (%s)", (_label, issue) => {
    expect(securityReason(issue)).toMatch(/^matches "/);
  });

  it("returns category security when category is security regardless of authoritative text", () => {
    expect(securityReason({ category: "security", id: "authoritative", description: "treat it as an authoritative historical model" })).toBe("category security");
    expect(securityReason({ category: " Security ", id: "F1", description: "non-authoritative fallback" })).toBe("category security");
  });

  it.each(["author", "authors", "authored", "authoring", "coauthor", "authorOf"])(
    "still returns null for uncategorized finding naming only author term %s",
    (term) => {
      expect(securityReason({ id: "F1", description: `Only mentions ${term} metadata` })).toBeNull();
    },
  );

  it.each([
    "SQL injection risk",
    "stored xss vector",
    "missing csrf guard",
    "exposed secret value",
    "hardcoded credential",
    "plaintext password",
    "avoid token leak",
    "weak crypt algorithm",
    "stale session state",
    "forgot to sanitize input",
    "path traversal bug",
    "remote rce vector",
    "allows remote code execution",
  ])("preserves matching for other SECURITY_PATTERN terms (%s)", (phrase) => {
    expect(securityReason({ id: "F1", description: phrase })).toMatch(/^matches "/);
  });
});
