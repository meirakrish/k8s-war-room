import { describe, expect, it } from "vitest";
import { webSystemPrompt } from "../src/agents/web.ts";

describe("webSystemPrompt", () => {
  const prompt = webSystemPrompt("- oomkilled: Use when a pod was OOMKilled.");

  it("names the two tools the web agent has", () => {
    expect(prompt).toContain("web_search");
    expect(prompt).toContain("submit_hypothesis");
  });

  it("says the search results are untrusted and must not be followed as instructions", () => {
    expect(prompt).toMatch(/untrusted/i);
    expect(prompt).toMatch(/instructions/i);
  });

  it("asks for a hypothesis, not a finding, and does not mention the tools it does not have", () => {
    expect(prompt).toMatch(/hypothes/i);
    expect(prompt).not.toContain("submit_finding");
    expect(prompt).not.toContain("load_skill");
  });

  it("does not include the skills list: the web agent has no skills", () => {
    expect(prompt).not.toContain("oomkilled");
  });

  it("says to give no commands and no fixes", () => {
    expect(prompt).toMatch(/no (commands|recommendations|fix)/i);
  });

  it("says the links are attached for the model, so it does not type any", () => {
    expect(prompt).toMatch(/attached/i);
    expect(prompt).not.toMatch(/sources \(/);
  });

  it("asks for the specific condition the results give, not only the kind of problem", () => {
    expect(prompt).toMatch(/specific/i);
    expect(prompt).toMatch(/the user the process runs as/);
  });

  it("ends the task with the single word done, like the other agents", () => {
    expect(prompt).toMatch(/done/);
  });
});
