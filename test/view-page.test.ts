import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { describeTeam } from "../src/agents/team.ts";
import { loadSkills } from "../src/skills/loader.ts";

// The page runs in a browser, and the project has no browser test tools, so these only check what can go wrong
// quietly: the page reads the pods and the run, draws everything as text, and styles a hypothesis apart from a finding.
// What it looks like is checked by opening it.
const page = readFileSync(new URL("../src/view/index.html", import.meta.url), "utf8");

describe("the page (src/view/index.html)", () => {
  it("reads the pods from /api/pods and the run from /api/run", () => {
    expect(page).toContain("/api/pods");
    expect(page).toContain("/api/run");
  });

  it("never puts text from the board or the run into the page as HTML", () => {
    expect(page).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it("has a place for the info, the problems, the skills and the pods", () => {
    for (const id of [
      "info-open",
      "problems-open",
      "skills-open",
      "tools-open",
      "agents-open",
      "pods",
      "state",
      "page",
    ]) {
      expect(page).toContain(`id="${id}"`);
    }
  });

  it("styles a hypothesis apart from a finding, and calls it unverified", () => {
    expect(page).toMatch(/\.hypothesis\b/);
    expect(page).toMatch(/unverified/i);
  });

  it("calls a task that got no result by that name, with a look of its own, and not working", () => {
    expect(page).toMatch(/stalled/);
    expect(page).toMatch(/\.pill\.stalled/);
  });

  it("draws each pod's timeline and resolution as the server wrote them", () => {
    expect(page).toContain("pod.timeline");
    expect(page).toContain("pod.resolution");
  });

  it("draws a proposal and a verdict inside their own steps of the timeline", () => {
    expect(page).toMatch(/"proposal"/);
    expect(page).toMatch(/"review"/);
  });

  it("opens a source link without sharing the page, in a new tab", () => {
    expect(page).toContain("noopener noreferrer");
  });

  it("keeps what is shown in the address, so a reload shows the same", () => {
    expect(page).toContain("location.hash");
    expect(page).toContain("replaceState");
  });

  it("says when it has lost the server, instead of going quiet", () => {
    expect(page).toMatch(/Not connected/);
  });

  // ---- proposals ----

  it("shows the reviewer's verdict and its reasons, and calls a block a block", () => {
    expect(page).toMatch(/review/i);
    expect(page).toMatch(/reasons/);
    expect(page).toMatch(/block/i);
  });

  it("draws the command only when the server gave one, in a block that can be copied", () => {
    expect(page).toMatch(/proposal\.command/);
    expect(page).toMatch(/navigator\.clipboard/);
    expect(page).toMatch(/Copy/);
  });

  it("styles a proposal's states: waiting, blocked and ready", () => {
    for (const state of ["awaiting_review", "blocked", "ready"]) {
      expect(page).toContain(state);
    }
  });

  it("does not build the command itself: it draws the one the server sends", () => {
    expect(page).not.toMatch(/kubectl --context|set resources|set image/);
  });
});

describe("the page's list headings", () => {
  it("name every skill, tool and agent, so none falls under Other", () => {
    const { agents, tools } = describeTeam();
    const skills = loadSkills(new URL("../skills", import.meta.url).pathname);
    const groups = page.slice(page.indexOf("const GROUPS"), page.indexOf("function grouped"));

    for (const { name } of [...agents, ...tools, ...skills]) {
      expect(groups).toContain(`"${name}"`);
    }
  });
});
