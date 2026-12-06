import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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

  it("has a place for the cluster, the namespaces, the summary, the filters and the pods", () => {
    for (const id of ["ctx", "version", "nodecount", "headline", "nav", "stats", "seg", "search", "pods", "state"]) {
      expect(page).toContain(`id="${id}"`);
    }
  });

  it("styles a hypothesis apart from a finding, and calls it unverified", () => {
    expect(page).toMatch(/\.hypothesis\b/);
    expect(page).toMatch(/unverified/i);
  });

  it("calls a task that got no result by that name, with a filter of its own, and not working", () => {
    expect(page).toMatch(/no result/i);
    expect(page).toMatch(/stalled/);
    expect(page).toMatch(/\.pill\.stalled/);
  });

  it("opens a source link without sharing the page, in a new tab", () => {
    expect(page).toContain("noopener noreferrer");
  });

  it("keeps the chosen namespace in the address, so a reload shows the same one", () => {
    expect(page).toContain("location.hash");
    expect(page).toContain("replaceState");
  });

  it("says when it has lost the server, instead of going quiet", () => {
    expect(page).toMatch(/Not connected/);
  });
});
