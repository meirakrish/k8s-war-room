import { describe, expect, it } from "vitest";
import { remediatorSystemPrompt } from "../src/agents/remediator.ts";

describe("remediatorSystemPrompt", () => {
  const prompt = remediatorSystemPrompt("- oomkilled: Use when a pod was OOMKilled.");

  it("names the two tools the remediator has", () => {
    expect(prompt).toContain("get_workload");
    expect(prompt).toContain("propose_fix");
  });

  it("says it only proposes: it cannot change the cluster, and nothing happens until a person runs it", () => {
    expect(prompt).toMatch(/propos/i);
    expect(prompt).toMatch(/cannot (change|apply)|never (change|apply)|only propose/i);
    expect(prompt).toMatch(/person runs/i);
  });

  it("says to read the workload before proposing, so the image and the limit are real", () => {
    expect(prompt).toMatch(/get_workload.*before|before.*propose_fix/is);
  });

  it("lists the changes it may propose, and the manual one for anything that needs a person", () => {
    expect(prompt).toContain("set_memory_limit");
    expect(prompt).toContain("set_image");
    expect(prompt).toContain("manual");
  });

  it("says not to invent a value: an image tag, a limit or a setting it has not seen", () => {
    expect(prompt).toMatch(/invent|guess/i);
  });

  it("says the web hypothesis is unverified, so it is not a reason on its own", () => {
    expect(prompt).toMatch(/unverified/i);
  });

  it("says the summary is the change itself, in one line, and not a description of what went wrong", () => {
    expect(prompt).toMatch(/summary[^.]*one line[^.]*what the change is/i);
    expect(prompt).toMatch(/not what went wrong/i);
  });

  it("says not to write a command: code writes it from the fields", () => {
    expect(prompt).toMatch(/no command|not write a command|do not write any command/i);
  });

  it("asks for what the change risks, and that the proposal is for the Deployment in the task", () => {
    expect(prompt).toMatch(/risk/i);
    expect(prompt).toMatch(/task/i);
  });

  it("does not mention tools it does not have, or the skills list", () => {
    expect(prompt).not.toContain("submit_finding");
    expect(prompt).not.toContain("web_search");
    expect(prompt).not.toContain("load_skill");
    expect(prompt).not.toContain("oomkilled");
  });

  it("ends the task with the single word done, like the other agents", () => {
    expect(prompt).toMatch(/done/);
  });
});
