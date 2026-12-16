import { describe, it, expect } from "vitest";
import { tools } from "../../src/mcp/tools.js";

const findTool = (name) => tools.find((t) => t.name === name);

describe("MCP tool descriptions name Planning Game only as an optional integration (HU-5778)", () => {
  it("ref names Linear, Jira or GitHub Issues as examples", () => {
    const description = findTool("kj_hu").inputSchema.properties.ref.description;
    expect(description).toMatch(/Linear, Jira, GitHub Issues/);
    expect(description).not.toMatch(/Planning Game/);
  });

  it("kj_discover pgTask and pgProject apply only with the optional Planning Game integration", () => {
    const { properties } = findTool("kj_discover").inputSchema;
    expect(properties.pgTask.description).toMatch(/^Only with the optional Planning Game integration enabled:/);
    expect(properties.pgProject.description).toMatch(/^Only with the optional Planning Game integration enabled:/);
    expect(properties.pgTask.description).not.toMatch(/KJC-TSK-0042/);
    expect(properties.pgProject.description).not.toMatch(/KJC-TSK-0042/);
  });

  it("kj_discover description says pgTask adds card details only with the integration enabled", () => {
    expect(findTool("kj_discover").description).toMatch(/With the optional Planning Game integration enabled, pgTask adds that card's details\.$/);
  });
});
