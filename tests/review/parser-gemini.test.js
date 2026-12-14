// HU-5699: gemini's --output-format json answers in a { response, stats } envelope; agentAnswerText unwraps it for every caller.
import { expect, it } from "vitest";
import { agentAnswerText } from "../../src/review/parser.js";

it("unwraps gemini's { response } envelope and leaves one whose response is no string as it came", () => {
  const usageOnly = '{"response":{"usageMetadata":{"promptTokenCount":1}}}';
  expect([JSON.stringify({ session_id: "s", response: "the answer", stats: {} }, null, 2), usageOnly].map((raw) => agentAnswerText(raw))).toEqual(["the answer", usageOnly]);
});
