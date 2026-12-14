import { describe, expect, it } from "vitest";
import { describeTeam } from "../src/agents/team.ts";

describe("describeTeam", () => {
  const { agents, tools } = describeTeam();

  it("lists Triage and the model agents, each with a role", () => {
    expect(agents.map((a) => a.name)).toEqual([
      "triage",
      "logs",
      "events",
      "services",
      "web",
      "remediator",
      "reviewer",
    ]);
    expect(agents.every((a) => a.role)).toBe(true);
  });

  it("describes every tool an agent has, once", () => {
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining(agents.flatMap((a) => a.tools)));
    expect(tools.every((t) => t.description)).toBe(true);
  });
});
