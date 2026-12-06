import { describe, expect, it } from "vitest";
import { reviewerSystemPrompt } from "../src/agents/reviewer.ts";

describe("reviewerSystemPrompt", () => {
  const prompt = reviewerSystemPrompt("- oomkilled: Use when a pod was OOMKilled.");

  it("names the two tools the reviewer has", () => {
    expect(prompt).toContain("get_workload");
    expect(prompt).toContain("submit_review");
  });

  it("says its verdict is ok or block, and that a block stops the proposal from being approved", () => {
    expect(prompt).toContain("ok");
    expect(prompt).toContain("block");
    expect(prompt).toMatch(/cannot be approved|stops|prevents|no one can approve/i);
  });

  it("says to read the workload before the verdict, so what it checks is what is really there", () => {
    expect(prompt).toMatch(/get_workload.*before|before.*submit_review/is);
  });

  it("lists what to check: that the container exists, that the current value is the one the proposal starts from, and that the change fits the cause", () => {
    expect(prompt).toMatch(/container/i);
    expect(prompt).toMatch(/current|really there/i);
    expect(prompt).toMatch(/cause/i);
  });

  it("says to block a change that is wrong or that the evidence does not support, and not one only because it is cautious or could be better", () => {
    expect(prompt).toMatch(/block/i);
    expect(prompt).toMatch(/evidence/i);
    expect(prompt).toMatch(/not .*(better|prefer|style)|only .*(wrong|unsupported)/i);
  });

  it("says a web hypothesis is unverified, so it is not a reason on its own", () => {
    expect(prompt).toMatch(/unverified/i);
  });

  it("says to give reasons and what it checked, quoting what it saw", () => {
    expect(prompt).toMatch(/reasons/i);
    expect(prompt).toMatch(/checked/i);
  });

  it("says it does not write a fix or a command: it only judges the proposal it was given", () => {
    expect(prompt).toMatch(/do not (write|propose)|not write a (fix|command)|only judge/i);
  });

  it("does not mention tools it does not have, or the skills list", () => {
    expect(prompt).not.toContain("propose_fix");
    expect(prompt).not.toContain("web_search");
    expect(prompt).not.toContain("submit_finding");
    expect(prompt).not.toContain("oomkilled");
  });

  it("ends the task with the single word done, like the other agents", () => {
    expect(prompt).toMatch(/done/);
  });
});
