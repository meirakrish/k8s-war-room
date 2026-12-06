import { describe, expect, it } from "vitest";
import { summarizeScopes, type PodState, type PodTaskView, type PodView } from "../src/view/pods.ts";

// The page has a sidebar of namespaces, with "All namespaces" first. Choosing one shows its numbers and its pods. The
// numbers are worked out here, not in the browser, so they can be tested, and the page only draws them.

const task = (agent: string, status: PodState): PodTaskView => ({
  id: `${agent}-${status}-${Math.random()}`,
  agent,
  status,
  kind: status === "done" ? "finding" : "pending",
});

const pod = (namespace: string, name: string, tasks: PodTaskView[], restarts?: number): PodView => ({
  namespace,
  pod: name,
  ...(restarts !== undefined && { restarts }),
  state: tasks.some((t) => t.status === "working")
    ? "working"
    : tasks.some((t) => t.status === "stalled")
      ? "stalled"
      : tasks.some((t) => t.status === "waiting")
        ? "waiting"
        : "done",
  steps: [{ label: "Triage", status: "done" }],
  tasks,
});

const done = (agent = "logs") => task(agent, "done");
const keys = (scopes: { key: string }[]) => scopes.map((s) => s.key);

describe("summarizeScopes: which scopes there are", () => {
  it("starts with all namespaces, then one scope for each namespace in the order given", () => {
    const scopes = summarizeScopes([], ["billing", "default", "shop"]);

    expect(keys(scopes)).toEqual(["all", "billing", "default", "shop"]);
    expect(scopes.map((s) => s.label)).toEqual(["All namespaces", "billing", "default", "shop"]);
  });

  it("has only the all scope for a cluster with no namespaces to scan", () => {
    expect(keys(summarizeScopes([], []))).toEqual(["all"]);
  });

  it("gives a namespace with no pods a scope of its own, since it was scanned", () => {
    const scopes = summarizeScopes([pod("shop", "a-5d4c8b7f9-aaaaa", [done()])], ["default", "shop"]);
    expect(scopes.find((s) => s.key === "default")).toMatchObject({ pods: 0, open: 0 });
  });

  it("adds a scope, after the others, for a namespace the pods name but the scan did not", () => {
    const scopes = summarizeScopes([pod("unknown", "task t1", [done()])], ["shop"]);
    expect(keys(scopes)).toEqual(["all", "shop", "unknown"]);
  });

  it("does not list a namespace twice when it is both given and named by a pod", () => {
    const scopes = summarizeScopes([pod("shop", "a-5d4c8b7f9-aaaaa", [done()])], ["shop"]);
    expect(keys(scopes)).toEqual(["all", "shop"]);
  });
});

describe("summarizeScopes: the numbers", () => {
  const pods = [
    pod("billing", "ledger-6cdbbf88d5-zp9fq", [done("logs"), done("web")], 6),
    pod("billing", "notifier-648849885b-z4h8k", [task("events", "working")], 0),
    pod("shop", "checkout-d6466c98c-kcwnw", [done("logs"), done("web")], 60),
    pod("shop", "recommender-5c5b6ccfbc-9h2j9", [task("logs", "waiting")], 60),
  ];
  const scopes = summarizeScopes(pods, ["billing", "default", "shop"]);
  const scope = (key: string) => scopes.find((s) => s.key === key)!;

  it("counts, for all namespaces, the pods, the tasks, the finished tasks, the lookups and the restarts", () => {
    expect(scope("all")).toMatchObject({ pods: 4, tasks: 6, tasksDone: 4, lookups: 2, restarts: 126 });
  });

  it("counts the same for one namespace, from its own pods only", () => {
    expect(scope("billing")).toMatchObject({ pods: 2, tasks: 3, tasksDone: 2, lookups: 1, restarts: 6 });
    expect(scope("shop")).toMatchObject({ pods: 2, tasks: 3, tasksDone: 2, lookups: 1, restarts: 120 });
  });

  it("counts every lookup, finished or not, as a web lookup", () => {
    const withPending = summarizeScopes(
      [pod("shop", "a-5d4c8b7f9-aaaaa", [done("logs"), task("web", "waiting")])],
      ["shop"],
    );
    expect(withPending[0]).toMatchObject({ lookups: 1, tasks: 2, tasksDone: 1 });
  });

  it("counts a pod whose restarts are not known as none", () => {
    expect(summarizeScopes([pod("shop", "p-5d4c8b7f9-aaaaa", [done()])], ["shop"])[0]!.restarts).toBe(0);
  });

  it("gives zeros for a scope with no pods", () => {
    expect(scope("default")).toMatchObject({ pods: 0, open: 0, tasks: 0, tasksDone: 0, lookups: 0, restarts: 0 });
  });

  it("counts the pods in each state, for the filter buttons, and all of them as all", () => {
    expect(scope("all").counts).toEqual({ all: 4, waiting: 1, working: 1, stalled: 0, done: 2 });
    expect(scope("billing").counts).toEqual({ all: 2, waiting: 0, working: 1, stalled: 0, done: 1 });
    expect(scope("default").counts).toEqual({ all: 0, waiting: 0, working: 0, stalled: 0, done: 0 });
  });

  it("counts the pods that are not done as open", () => {
    expect(scope("all").open).toBe(2);
    expect(scope("billing").open).toBe(1);
    expect(scope("shop").open).toBe(1);
  });
});

describe("summarizeScopes: the badge", () => {
  const badgeOf = (pods: PodView[], namespace: string) =>
    summarizeScopes(pods, [namespace]).find((s) => s.key === namespace)!;

  it("says no issues, in a good tone, for a namespace with no unhealthy pods", () => {
    expect(badgeOf([], "default")).toMatchObject({ badge: "no issues", tone: "ok" });
  });

  it("says how many pods are open, in a bad tone, while any pod is not done", () => {
    const pods = [
      pod("shop", "a-5d4c8b7f9-aaaaa", [done()]),
      pod("shop", "b-5d4c8b7f9-bbbbb", [task("logs", "waiting")]),
    ];
    expect(badgeOf(pods, "shop")).toMatchObject({ badge: "1 open", tone: "bad" });
  });

  it("says all done, in a good tone, when every pod is done", () => {
    expect(badgeOf([pod("shop", "a-5d4c8b7f9-aaaaa", [done()])], "shop")).toMatchObject({
      badge: "all done",
      tone: "ok",
    });
  });

  it("gives the all scope a badge in the same way", () => {
    const all = summarizeScopes([pod("shop", "a-5d4c8b7f9-aaaaa", [task("logs", "working")])], ["shop"])[0]!;
    expect(all).toMatchObject({ key: "all", badge: "1 open", tone: "bad" });
    expect(summarizeScopes([], [])[0]).toMatchObject({ badge: "no issues", tone: "ok" });
  });
});

describe("summarizeScopes", () => {
  it("does not change what it is given", () => {
    const pods = [pod("shop", "a-5d4c8b7f9-aaaaa", [done()], 3)];
    const copy = structuredClone(pods);
    summarizeScopes(pods, ["shop"]);
    expect(pods).toEqual(copy);
  });
});

describe("summarizeScopes: pods that got no result", () => {
  const scopes = summarizeScopes(
    [
      pod("shop", "a-5d4c8b7f9-aaaaa", [done()]),
      pod("shop", "b-5d4c8b7f9-bbbbb", [task("logs", "stalled")]),
      pod("billing", "c-5d4c8b7f9-ccccc", [done("logs"), task("web", "stalled")]),
    ],
    ["billing", "shop"],
  );
  const scope = (key: string) => scopes.find((s) => s.key === key)!;

  it("counts them on their own, for the filter button", () => {
    expect(scope("all").counts).toEqual({ all: 3, waiting: 0, working: 0, stalled: 2, done: 1 });
    expect(scope("shop").counts).toEqual({ all: 2, waiting: 0, working: 0, stalled: 1, done: 1 });
  });

  it("counts them as open: they are not done, and the badge says so", () => {
    expect(scope("billing")).toMatchObject({ open: 1, badge: "1 open", tone: "bad" });
    expect(scope("all")).toMatchObject({ open: 2 });
  });

  it("does not count a task that got no result as finished", () => {
    expect(scope("billing")).toMatchObject({ tasks: 2, tasksDone: 1 });
  });
});

describe("summarizeScopes: the remediator's and the reviewer's tasks", () => {
  it("counts them like any other task, done or not", () => {
    const pods = [pod("shop", "a-5d4c8b7f9-aaaaa", [done("logs"), done("remediator"), task("reviewer", "waiting")])];

    expect(summarizeScopes(pods, ["shop"])[0]).toMatchObject({ tasks: 3, tasksDone: 2 });
  });

  it("counts a pod whose remediator got no result as stalled", () => {
    const pods = [pod("shop", "a-5d4c8b7f9-aaaaa", [done("logs"), task("remediator", "stalled")])];

    expect(summarizeScopes(pods, ["shop"])[0]!.counts).toMatchObject({ stalled: 1, done: 0 });
  });
});
