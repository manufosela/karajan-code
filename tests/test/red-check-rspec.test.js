// HU-5610: kj test picks rspec for a Ruby project and judges each tester file from its JSON report.
import { describe, expect, it } from "vitest";
import { chooseRunner, classify } from "../../src/test/red-check.js";

const chosen = ({ root = [], gemfile = "" }, files = ["spec/a_spec.rb"]) =>
  chooseRunner({ has: (name) => root.includes(name), source: (path) => (path === "Gemfile" ? gemfile : ""), reportFile: "/p/report" }, files);
const ARGS = ["--format", "json", "--out", "/p/report", "spec/a_spec.rb"];

describe("chooseRunner rspec", () => {
  it("runs rspec when the root has .rspec and no Gemfile", () => {
    expect(chosen({ root: [".rspec"] })).toEqual({ name: "rspec", command: "rspec", args: ARGS });
  });
  it("runs it through bundle when the Gemfile names rspec", () => {
    expect(chosen({ root: ["Gemfile"], gemfile: 'gem "rspec", "~> 3.13"\n' })).toEqual({ name: "rspec", command: "bundle", args: ["exec", "rspec", ...ARGS] });
  });
  it("knows no runner without either", () => {
    expect(chosen({ root: ["Gemfile"], gemfile: 'gem "minitest"\n' })).toBeNull();
  });
  it("leaves mixed Ruby and JavaScript files to the other runners", () => {
    const runner = chooseRunner({ pkg: { devDependencies: { vitest: "1" } }, has: () => true, reportFile: "/p/report" }, ["spec/a_spec.rb", "test/a.test.js"]);
    expect(runner.name).toBe("vitest");
  });
});

const NOT_MET = "RSpec::Expectations::ExpectationNotMetError";
const A = "spec/a_spec.rb";
const failed = (file, cls) => ({ status: "failed", file_path: `./${file}`, full_description: "x", exception: { class: cls, message: "m" } });
const passed = (file) => ({ status: "passed", file_path: `./${file}`, full_description: "x" });
const pending = (file) => ({ status: "pending", file_path: `./${file}`, full_description: "x" });
const loading = (file, error) => `\nAn error occurred while loading ./${file}. - Did you mean?\n  rspec ./spec/red_spec.rb\n\nFailure/Error: require_relative "../lib/multiply"\n\n${error}:\n  boom\n# ./${file}:1:in x`;
const judged = ({ examples = [], messages, outside = 0, exitCode = 1, files = [A] }) =>
  classify({ runner: "rspec", exitCode, report: { examples, messages, summary: { errors_outside_of_examples_count: outside } }, files, root: "/p" });

describe("classify rspec", () => {
  it.each([NOT_MET, "RSpec::Expectations::MultipleExpectationsNotMetError"])("is red on %s", (cls) => {
    expect(judged({ examples: [failed(A, cls), passed(A), pending(A)] })).toEqual({ verdict: "red", reason: "1 test(s) failed" });
  });
  it.each(["TypeError", "RuntimeError", "NameError"])("is unverified on %s, even beside a failed expectation", (cls) => {
    expect(judged({ examples: [failed(A, cls)] }).verdict).toBe("unverified");
    expect(judged({ examples: [failed(A, NOT_MET), failed(A, cls)] }).verdict).toBe("unverified");
  });
  it("is green, naming the file, when a file only passes beside a red one", () => {
    const result = judged({ examples: [failed(A, NOT_MET), passed("spec/b_spec.rb")], files: [A, "spec/b_spec.rb"] });
    expect(result).toEqual({ verdict: "green", reason: "spec/b_spec.rb has no failing test" });
  });
  it("is unverified when the file requires one that is not there yet", () => {
    const result = judged({ messages: [loading(A, "LoadError")], outside: 1 });
    expect(result).toEqual({ verdict: "unverified", reason: `${A} requires a file that does not exist yet or is not installed` });
  });
  it("is an error, naming the file, on any other load error", () => {
    const result = judged({ messages: [loading(A, "SyntaxError")], outside: 1 });
    expect(result).toEqual({ verdict: "error", reason: `${A} failed to load: SyntaxError:` });
  });
  it("is an error, naming the class, on rspec's own wording for a syntax error", () => {
    const message = "\nWhile loading ./spec/syntax_spec.rb a `raise SyntaxError` occurred, RSpec will now quit.\nFailure/Error: __send__(method, file)\n\nSyntaxError:\n  --> /abs/spec/syntax_spec.rb\n ...";
    const result = judged({ messages: [message], outside: 1, files: ["spec/syntax_spec.rb"] });
    expect(result).toEqual({ verdict: "error", reason: "spec/syntax_spec.rb failed to load: SyntaxError" });
  });
  it("is unverified for a file aborted by another's load error", () => {
    const result = judged({ messages: [loading("spec/b_spec.rb", "LoadError")], outside: 1 });
    expect(result).toEqual({ verdict: "unverified", reason: `rspec stopped before running ${A} (another file failed to load)` });
  });
  const AFTER_ALL = "\nAn error occurred in an `after(:context)` hook.\nFailure/Error: after(:all) { raise \"after boom\" }\n\nRuntimeError:\n  after boom\n# ./spec/afterall_spec.rb:2:in ...";
  const OUTSIDE = "rspec reported an error outside the examples (a before(:all)/after(:all) hook or similar)";
  it("is unverified on a hook error outside the examples, even beside a failed expectation", () => {
    const result = judged({ examples: [failed(A, NOT_MET)], messages: [AFTER_ALL], outside: 1 });
    expect(result).toEqual({ verdict: "unverified", reason: `${OUTSIDE}: An error occurred in an \`after(:context)\` hook.` });
  });
  it("is unverified when rspec counts more outside errors than the messages it wrote", () => {
    const result = judged({ examples: [failed(A, NOT_MET)], outside: 1 });
    expect(result).toEqual({ verdict: "unverified", reason: `${OUTSIDE}: no message in the report` });
  });
  it("keeps a file's own load error beside a hook error", () => {
    const result = judged({ messages: [loading(A, "SyntaxError"), AFTER_ALL], outside: 2 });
    expect(result).toEqual({ verdict: "error", reason: `${A} failed to load: SyntaxError:` });
  });
  it("is green when the run passed", () => {
    expect(judged({ examples: [passed(A)], exitCode: 0 })).toEqual({ verdict: "green", reason: "the run passed" });
  });
  it("is an error when only pending examples ran, or there is no report", () => {
    expect(judged({ examples: [pending(A)], exitCode: 0 }).verdict).toBe("error");
    expect(classify({ runner: "rspec", exitCode: 1, report: null, files: [A], root: "/p" })).toEqual({ verdict: "error", reason: "rspec wrote no report (exit 1)" });
  });
});
