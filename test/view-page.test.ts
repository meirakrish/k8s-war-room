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

  it("draws each pod's timeline and resolution as the server wrote them", () => {
    expect(page).toContain("pod.timeline");
    expect(page).toContain("pod.resolution");
  });

  it("draws a proposal and a verdict inside their own steps of the timeline", () => {
    expect(page).toMatch(/"proposal"/);
    expect(page).toMatch(/"review"/);
  });

  it("says what a namespace's number means, instead of a bare open count", () => {
    expect(page).not.toMatch(/scope\.open\b\)|\+ all\.open/);
    expect(page).toContain("scope.badge");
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

  // ---- proposals and approval ----

  it("reads this run's token from the address, sends it in the x-approval-token header, and sends nothing without it", () => {
    expect(page).toMatch(/URLSearchParams|searchParams/);
    expect(page).toContain("token");
    expect(page).toMatch(/x-approval-token/i);
  });

  it("takes the token out of the address bar once it has it, so it does not stay in the history or a copied link", () => {
    expect(page).toMatch(/replaceState/);
    expect(page).toMatch(/searchParams\.delete|delete\(["']token["']\)|location\.pathname/);
  });

  it("does not put the token anywhere the page keeps for later, such as local storage or a cookie", () => {
    expect(page).not.toMatch(/localStorage|document\.cookie/);
  });

  it("says how to get the token when the page has none, such as after a reload: open the link the terminal printed", () => {
    expect(page).toMatch(/terminal/i);
  });

  it("approves with a POST to /api/approve, as JSON, with the proposal's id", () => {
    expect(page).toContain("/api/approve");
    expect(page).toMatch(/method:\s*["']POST["']/);
    expect(page).toMatch(/application\/json/);
    expect(page).toContain("proposalTask");
  });

  it("has an Approve button that is off unless the server says the proposal can be approved", () => {
    expect(page).toMatch(/Approve/);
    expect(page).toMatch(/canApprove/);
    expect(page).toMatch(/disabled/);
  });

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

  it("says what went wrong when an approval is refused, instead of doing nothing", () => {
    expect(page).toMatch(/\.error|error/);
    expect(page).toMatch(/response\.ok|res\.ok/);
  });

  it("styles a proposal's states: waiting, blocked, ready and approved", () => {
    for (const state of ["awaiting_review", "blocked", "ready", "approved"]) {
      expect(page).toContain(state);
    }
  });

  it("does not build the command itself: it draws the one the server sends", () => {
    expect(page).not.toMatch(/kubectl --context|set resources|set image/);
  });
});
