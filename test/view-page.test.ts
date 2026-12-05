import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The page runs in a browser, and the project has no browser test tools, so these only check what can go wrong
// quietly: the page reads the run, draws everything as text, and styles a hypothesis apart from a finding.
// What it looks like is checked by opening it.
const page = readFileSync(new URL("../src/view/index.html", import.meta.url), "utf8");

describe("the page (src/view/index.html)", () => {
  it("reads the run from /api/run as well as the board from /api/board", () => {
    expect(page).toContain("/api/run");
    expect(page).toContain("/api/board");
  });

  it("never puts text from the board or the run into the page as HTML", () => {
    expect(page).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it("has a header with a place for the headline, what Triage checked, the state and the namespaces", () => {
    for (const id of ["headline", "checked", "state", "namespaces"]) {
      expect(page).toContain(`id="${id}"`);
    }
  });

  it("shows the namespace on each card, read from the task's `Namespace:` text", () => {
    expect(page).toMatch(/Namespace: /);
  });

  it("styles a hypothesis apart from a finding, and calls it unverified", () => {
    expect(page).toMatch(/\.hypothesis\b/);
    expect(page).toMatch(/unverified/i);
  });
});
