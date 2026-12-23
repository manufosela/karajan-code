import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const landing = "apps/landing/docs/src/content/docs";
const files = [
  "README.md", "AGENTS.md", "SECURITY.md", "docs/ARCHITECTURE.md",
  "docs/COMPARISON.md", "docs/DOCKER.md", "docs/GETTING-STARTED.md",
  "docs/HARDENING-AGAINST-AI.md", "docs/TESTS.md", "docs/README.es.md",
];
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isDirectory() ? walk(path) : /\.mdx?$/.test(path) ? [path] : [];
});
const historical = (path) => /(?:^|\/)history(?:\/|\.[^/]+$)/i.test(path)
  || /^(?:es\/)?index\.mdx$/.test(relative(landing, path))
  || /^(?:es\/)?architecture\/feature-tour\.mdx$/.test(relative(landing, path))
  || /(?:^|\/)v4\/migration\.md$/.test(path);
const pages = walk(landing).filter((path) => !historical(path));
const lines = (path) => readFileSync(path, "utf8").split(/\r?\n/);
const forbidden = /gemini\s+cli|@google\/gemini-cli|google-gemini\/gemini-cli|kj\s+agents\s+set\s+\S+\s+gemini\b|--(?:coder|reviewer)(?:\s+|=)gemini\b|use\s+gemini\s+as\s+coder|gemini-agent\.js|which\s+gemini\b/i;
const agentList = (line) => /\bclaude\b/i.test(line) && /\bcodex\b/i.test(line)
  && /\bgemini\b(?![-/])/i.test(line);

describe("retired Gemini CLI documentation", () => {
  it("does not offer the retired CLI in living documentation", () => {
    const findings = [...files, ...walk("docs/prompts"), ...pages].flatMap((path) =>
      lines(path).flatMap((line, index) => {
        if (/\b(?:retired|retirad[oa])\b/i.test(line)) return [];
        if (/\b(?:CO_AUTHOR|ATTRIBUTION|SIGNED_OFF)\b/.test(line)) return [];
        if (/\/pieces\/human-acts\.md$/.test(path)) return [];
        return forbidden.test(line) || agentList(line) ? [`${path}:${index + 1}: ${line.trim()}`] : [];
      }));
    expect(findings, findings.join("\n")).toEqual([]);
  });

  it.each(["getting-started/installation.md", "es/getting-started/installation.md"])(
    "%s explains how to install agy", (page) => {
      const path = join(landing, page);
      const content = readFileSync(path, "utf8");
      expect(content, `${path}: installation guidance for agy is missing`).toMatch(/(?:install|instal|npm|brew|https?:\/\/)[\s\S]{0,500}\bagy\b|\bagy\b[\s\S]{0,500}(?:install|instal|npm|brew|https?:\/\/)/i);
    },
  );

  it("keeps Spanish twins of English pages that mention agy in sync", () => {
    const findings = pages.filter((path) => !relative(landing, path).startsWith("es/"))
      .flatMap((path) => {
        const index = lines(path).findIndex((line) => /\bagy\b/i.test(line));
        if (index < 0) return [];
        const twin = join(landing, "es", relative(landing, path));
        return existsSync(twin) && /\bagy\b/i.test(readFileSync(twin, "utf8"))
          ? [] : [`${path}:${index + 1}: ${twin} is missing or does not mention agy`];
      });
    expect(findings, findings.join("\n")).toEqual([]);
  });
});
