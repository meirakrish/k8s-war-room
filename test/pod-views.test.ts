import { describe, expect, it } from "vitest";
import type { Post, Task } from "../src/board/types.ts";
import { buildPodViews } from "../src/view/pods.ts";

// The board holds tasks and posts as text. The page shows one card for each pod, so the view groups them, reads the
// facts out of the text, and gives the page plain fields to draw. Here that is tested without a browser.

const triageText = (namespace: string, pod: string, details: string) =>
  `Namespace: ${namespace}, Pod: ${pod}, phase: Running, container: app, state: waiting, ${details}`;

const crashed = (namespace: string, pod: string, restarts = 4) =>
  triageText(
    namespace,
    pod,
    `reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: ${restarts}`,
  );

let counter = 0;
const task = (changes: Partial<Task> & Pick<Task, "description" | "forAgent">): Task => ({
  id: `t${++counter}`,
  status: "open",
  author: changes.forAgent === "web" ? "lookup" : "triage",
  ...changes,
});

const finding = (taskId: string, cause = "DATABASE_URL is not set", notVisible = "the pod's environment"): Post => ({
  taskId,
  author: "logs",
  type: "finding",
  text: `Cause: ${cause}\nNot visible: ${notVisible}`,
  evidence: 'reason Error, exit code 1, last log line "FATAL: DATABASE_URL is not set"',
});

const hypothesis = (taskId: string, evidence = "https://example.com/a, https://example.com/b"): Post => ({
  taskId,
  author: "web",
  type: "hypothesis",
  text: "Explanation: the variable was not passed to the container\nNot verified: whether this pod is missing it",
  evidence,
});

const lookupText = (namespace: string, pod: string) =>
  `Namespace: ${namespace}, Pod: ${pod}\nSearch the web for an explanation of this error: FATAL: DATABASE_URL is not set`;

describe("buildPodViews: grouping", () => {
  it("gives nothing for an empty board", () => {
    expect(buildPodViews([], [])).toEqual([]);
  });

  it("gives one view for each pod, with its namespace and name", () => {
    const tasks = [
      task({ description: crashed("shop", "checkout-d6466c98c-kcwnw"), forAgent: "logs" }),
      task({ description: crashed("billing", "ledger-6cdbbf88d5-zp9fq"), forAgent: "logs" }),
    ];

    const views = buildPodViews(tasks, []);

    expect(views.map((v) => [v.namespace, v.pod])).toEqual([
      ["shop", "checkout-d6466c98c-kcwnw"],
      ["billing", "ledger-6cdbbf88d5-zp9fq"],
    ]);
  });

  it("puts a pod's lookup task in the same view as its first task, as a second task of that pod", () => {
    const logs = task({ description: crashed("shop", "checkout-d6466c98c-kcwnw"), forAgent: "logs", status: "closed" });
    const web = task({ description: lookupText("shop", "checkout-d6466c98c-kcwnw"), forAgent: "web", status: "open" });

    const views = buildPodViews([logs, web], [finding(logs.id)]);

    expect(views).toHaveLength(1);
    expect(views[0]!.tasks.map((t) => t.agent)).toEqual(["logs", "web"]);
  });

  it("keeps two pods with the same name in different namespaces apart", () => {
    const tasks = [
      task({ description: crashed("blue", "web-6d4cf56db6-xk2lq"), forAgent: "logs" }),
      task({ description: crashed("green", "web-6d4cf56db6-xk2lq"), forAgent: "logs" }),
    ];

    expect(buildPodViews(tasks, []).map((v) => v.namespace)).toEqual(["blue", "green"]);
  });

  it("does not join a pod whose name only starts like another's", () => {
    const tasks = [
      task({ description: crashed("shop", "api-5d4c8b7f9-abcde"), forAgent: "logs" }),
      task({ description: crashed("shop", "api-5d4c8b7f9-abcdef"), forAgent: "logs" }),
    ];

    expect(buildPodViews(tasks, [])).toHaveLength(2);
  });

  it("lists the pods in the order they first appear on the board", () => {
    const first = task({ description: crashed("shop", "zeta-5d4c8b7f9-aaaaa"), forAgent: "logs" });
    const second = task({ description: crashed("billing", "alpha-5d4c8b7f9-bbbbb"), forAgent: "logs" });
    const lookupForFirst = task({ description: lookupText("shop", "zeta-5d4c8b7f9-aaaaa"), forAgent: "web" });

    const views = buildPodViews([first, second, lookupForFirst], []);

    expect(views.map((v) => v.pod)).toEqual(["zeta-5d4c8b7f9-aaaaa", "alpha-5d4c8b7f9-bbbbb"]);
  });

  it("shows a task that names no pod as a view of its own, so nothing on the board is hidden", () => {
    const odd = task({ description: "check something", forAgent: "logs" });

    const [view] = buildPodViews([odd], []);

    expect(view).toMatchObject({ namespace: "unknown", pod: `task ${odd.id}` });
    expect(view!.tasks).toHaveLength(1);
  });

  it("ignores a post that belongs to no task", () => {
    const orphan: Post = { author: "triage", type: "finding", text: "a note", evidence: "none" };
    expect(buildPodViews([], [orphan])).toEqual([]);
  });
});

describe("buildPodViews: the facts of a pod", () => {
  it("reads the reason, the last reason, the exit code and the restarts from the task", () => {
    const [view] = buildPodViews(
      [task({ description: crashed("shop", "checkout-d6466c98c-kcwnw", 60), forAgent: "logs" })],
      [],
    );

    expect(view).toMatchObject({ reason: "CrashLoopBackOff", lastReason: "Error", exitCode: 1, restarts: 60 });
  });

  it("reads an OOMKilled pod: its last reason and exit code 137", () => {
    const description = triageText(
      "shop",
      "recommender-5c5b6ccfbc-9h2j9",
      "reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 10",
    );

    const [view] = buildPodViews([task({ description, forAgent: "logs" })], []);

    expect(view).toMatchObject({ reason: "CrashLoopBackOff", lastReason: "OOMKilled", exitCode: 137, restarts: 10 });
  });

  it("leaves out what the task does not say, for a pod that never started", () => {
    const description = triageText(
      "shop",
      "payments-5d966647dc-xvrzs",
      'reason: ImagePullBackOff, restart count: 0, message: "not found"',
    );

    const [view] = buildPodViews([task({ description, forAgent: "events" })], []);

    expect(view).toMatchObject({ reason: "ImagePullBackOff", restarts: 0 });
    expect(view!.exitCode).toBeUndefined();
    expect(view!.lastReason).toBeUndefined();
  });

  it("does not take the reason from the word 'reason' inside 'last reason'", () => {
    const description = triageText(
      "shop",
      "x-5d4c8b7f9-aaaaa",
      "last reason: Error, last exit code: 1, restart count: 2",
    );

    const [view] = buildPodViews([task({ description, forAgent: "logs" })], []);

    expect(view!.reason).toBeUndefined();
    expect(view!.lastReason).toBe("Error");
  });

  it("takes the facts from the first task of the pod, not from its lookup task", () => {
    const logs = task({ description: crashed("shop", "checkout-d6466c98c-kcwnw", 7), forAgent: "logs" });
    const web = task({ description: lookupText("shop", "checkout-d6466c98c-kcwnw"), forAgent: "web" });

    const [view] = buildPodViews([web, logs], []);

    expect(view).toMatchObject({ reason: "CrashLoopBackOff", restarts: 7 });
  });
});

describe("buildPodViews: a pod's tasks", () => {
  it("maps the board's states to waiting, working and done", () => {
    const tasks = [
      task({ description: crashed("shop", "a-5d4c8b7f9-aaaaa"), forAgent: "logs", status: "open" }),
      task({
        description: crashed("shop", "b-5d4c8b7f9-bbbbb"),
        forAgent: "logs",
        status: "inProgress",
        claimedBy: "logs",
      }),
      task({
        description: crashed("shop", "c-5d4c8b7f9-ccccc"),
        forAgent: "logs",
        status: "closed",
        claimedBy: "logs",
      }),
    ];

    const views = buildPodViews(tasks, [finding(tasks[2]!.id)], { runningTaskIds: [tasks[1]!.id] });

    expect(views.map((v) => v.tasks[0]!.status)).toEqual(["waiting", "working", "done"]);
  });

  it("reads a finding's cause, what is not visible and its evidence", () => {
    const logs = task({
      description: crashed("shop", "checkout-d6466c98c-kcwnw"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });

    const [view] = buildPodViews([logs], [finding(logs.id, "DATABASE_URL is not set", "the pod's environment")]);

    expect(view!.tasks[0]).toMatchObject({
      kind: "finding",
      agent: "logs",
      cause: "DATABASE_URL is not set",
      notVisible: "the pod's environment",
      evidence: 'reason Error, exit code 1, last log line "FATAL: DATABASE_URL is not set"',
    });
  });

  it("reads a cause that runs over several lines", () => {
    const logs = task({
      description: crashed("shop", "x-5d4c8b7f9-aaaaa"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });

    const [view] = buildPodViews([logs], [finding(logs.id, "first line\nsecond line", "the spec")]);

    expect(view!.tasks[0]).toMatchObject({ cause: "first line\nsecond line", notVisible: "the spec" });
  });

  it("reads a hypothesis: its explanation, what is not verified, and its links one by one", () => {
    const logs = task({
      description: crashed("shop", "checkout-d6466c98c-kcwnw"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });
    const web = task({
      description: lookupText("shop", "checkout-d6466c98c-kcwnw"),
      forAgent: "web",
      status: "closed",
      claimedBy: "web",
    });

    const [view] = buildPodViews([logs, web], [finding(logs.id), hypothesis(web.id)]);

    expect(view!.tasks[1]).toMatchObject({
      kind: "hypothesis",
      agent: "web",
      explanation: "the variable was not passed to the container",
      notVerified: "whether this pod is missing it",
      links: ["https://example.com/a", "https://example.com/b"],
    });
  });

  it("gives no links when the search found nothing", () => {
    const web = task({
      description: lookupText("shop", "x-5d4c8b7f9-aaaaa"),
      forAgent: "web",
      status: "closed",
      claimedBy: "web",
    });

    const [view] = buildPodViews([web], [hypothesis(web.id, "no sources: the search returned no results")]);

    expect(view!.tasks[0]).toMatchObject({ kind: "hypothesis", links: [] });
  });

  it("shows a task that is not done as pending, with nothing to read yet", () => {
    const logs = task({
      description: crashed("shop", "x-5d4c8b7f9-aaaaa"),
      forAgent: "logs",
      status: "inProgress",
      claimedBy: "logs",
    });

    const [view] = buildPodViews([logs], [], { runningTaskIds: [logs.id] });

    expect(view!.tasks[0]).toMatchObject({ kind: "pending", status: "working" });
    expect(view!.tasks[0]!.cause).toBeUndefined();
  });

  it("takes each task's result from its own post, not another pod's", () => {
    const a = task({
      description: crashed("shop", "a-5d4c8b7f9-aaaaa"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });
    const b = task({
      description: crashed("shop", "b-5d4c8b7f9-bbbbb"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });

    const views = buildPodViews([a, b], [finding(a.id, "cause of a"), finding(b.id, "cause of b")]);

    expect(views.map((v) => v.tasks[0]!.cause)).toEqual(["cause of a", "cause of b"]);
  });

  it("gives each task its id, so the page can tell them apart", () => {
    const logs = task({ description: crashed("shop", "x-5d4c8b7f9-aaaaa"), forAgent: "logs" });
    expect(buildPodViews([logs], [])[0]!.tasks[0]!.id).toBe(logs.id);
  });
});

describe("buildPodViews: the pod's state and steps", () => {
  const closed = (description: string, forAgent: Task["forAgent"]) =>
    task({ description, forAgent, status: "closed", claimedBy: forAgent });

  it("is done when all of its tasks are", () => {
    const logs = closed(crashed("shop", "x-5d4c8b7f9-aaaaa"), "logs");
    const web = closed(lookupText("shop", "x-5d4c8b7f9-aaaaa"), "web");

    expect(buildPodViews([logs, web], [finding(logs.id), hypothesis(web.id)])[0]!.state).toBe("done");
  });

  it("is working when any task is being worked on, even if another is waiting", () => {
    const logs = task({
      description: crashed("shop", "x-5d4c8b7f9-aaaaa"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });
    const web = task({
      description: lookupText("shop", "x-5d4c8b7f9-aaaaa"),
      forAgent: "web",
      status: "inProgress",
      claimedBy: "web",
    });
    const waiting = task({ description: lookupText("shop", "x-5d4c8b7f9-aaaaa"), forAgent: "web", status: "open" });

    expect(buildPodViews([logs, web, waiting], [finding(logs.id)], { runningTaskIds: [web.id] })[0]!.state).toBe(
      "working",
    );
  });

  it("is waiting when a task is waiting and none is being worked on", () => {
    const logs = task({ description: crashed("shop", "x-5d4c8b7f9-aaaaa"), forAgent: "logs", status: "open" });
    expect(buildPodViews([logs], [])[0]!.state).toBe("waiting");
  });

  it("starts its steps with Triage, which is always done, then one step for each task", () => {
    const logs = closed(crashed("shop", "x-5d4c8b7f9-aaaaa"), "logs");
    const web = task({ description: lookupText("shop", "x-5d4c8b7f9-aaaaa"), forAgent: "web", status: "open" });

    const [view] = buildPodViews([logs, web], [finding(logs.id)]);

    expect(view!.steps).toEqual([
      { label: "Triage", status: "done" },
      { label: "logs", status: "done" },
      { label: "web", status: "waiting" },
    ]);
  });

  it("names the events agent's step for a pod that never started", () => {
    const events = task({
      description: triageText("shop", "p-5d4c8b7f9-aaaaa", "reason: ImagePullBackOff"),
      forAgent: "events",
    });
    expect(buildPodViews([events], [])[0]!.steps.map((s) => s.label)).toEqual(["Triage", "events"]);
  });
});

describe("buildPodViews", () => {
  it("does not change what it is given", () => {
    const logs = task({
      description: crashed("shop", "x-5d4c8b7f9-aaaaa"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });
    const tasks = [logs];
    const posts = [finding(logs.id)];
    const copy = structuredClone({ tasks, posts });

    buildPodViews(tasks, posts);

    expect({ tasks, posts }).toEqual(copy);
  });

  it("returns plain text and numbers only, which the page draws as text", () => {
    const logs = task({
      description: crashed("shop", "x-5d4c8b7f9-aaaaa"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });
    const post = { ...finding(logs.id), text: "Cause: <img src=x onerror=alert(1)>\nNot visible: <b>x</b>" };

    const [view] = buildPodViews([logs], [post]);

    expect(view!.tasks[0]!.cause).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("buildPodViews: the owner", () => {
  it("reads the owner Triage wrote, as a kind and a name", () => {
    const description = triageText(
      "shop",
      "recommender-5c5b6ccfbc-9h2j9",
      "owner: Deployment/recommender, reason: CrashLoopBackOff, restart count: 3",
    );
    const [view] = buildPodViews([task({ description, forAgent: "logs" })], []);

    expect(view!.owner).toEqual({ kind: "Deployment", name: "recommender" });
  });

  it("leaves the owner out when the task does not say", () => {
    const [view] = buildPodViews([task({ description: crashed("shop", "x-5d4c8b7f9-aaaaa"), forAgent: "logs" })], []);
    expect(view!.owner).toBeUndefined();
  });

  it("does not take the owner for the reason, or the reason for the owner", () => {
    const description = `Namespace: shop, Pod: p-5d4c8b7f9-aaaaa, phase: Running, owner: Deployment/p, container: app, state: waiting, reason: CrashLoopBackOff, restart count: 2`;
    const [view] = buildPodViews([task({ description, forAgent: "logs" })], []);

    expect(view).toMatchObject({ reason: "CrashLoopBackOff", restarts: 2, owner: { kind: "Deployment", name: "p" } });
  });
});

// The remediator's and the reviewer's tasks are tasks like the others: they count toward a pod's tasks and steps, they can be
// waiting, working, done or stalled, and a stuck one must show. The page gives them no panel of their own, since a delivered
// proposal and a delivered verdict are drawn as the pod's proposal, so their kind says that.
describe("buildPodViews: the remediator's and the reviewer's tasks", () => {
  const header = (pod: string) => `Namespace: shop, Pod: ${pod}, owner: Deployment/x`;
  const logsDone = (pod = "x-5d4c8b7f9-aaaaa") =>
    task({ description: crashed("shop", pod), forAgent: "logs", status: "closed", claimedBy: "logs" });
  const fix = (status: Task["status"], pod = "x-5d4c8b7f9-aaaaa") =>
    task({
      description: `${header(pod)}\nCause: c\nEvidence: e`,
      forAgent: "remediator",
      status,
      ...(status !== "open" && { claimedBy: "remediator" }),
    });
  const review = (status: Task["status"], pod = "x-5d4c8b7f9-aaaaa") =>
    task({
      description: `${header(pod)}\nProposal: raise it`,
      forAgent: "reviewer",
      status,
      ...(status !== "open" && { claimedBy: "reviewer" }),
    });
  const proposalPost = (taskId: string, author = "remediator"): Post => ({
    taskId,
    author,
    type: "decision",
    text: "Proposal: raise it\nWhy: x\nRisk: y",
    evidence: "{}",
  });

  it("counts them among a pod's tasks and steps, after the investigation", () => {
    const logs = logsDone();
    const remediation = fix("closed");
    const verdict = review("closed");

    const [view] = buildPodViews(
      [logs, remediation, verdict],
      [finding(logs.id), proposalPost(remediation.id), proposalPost(verdict.id, "reviewer")],
    );

    expect(view!.tasks.map((t) => t.agent)).toEqual(["logs", "remediator", "reviewer"]);
    expect(view!.steps.map((s) => s.label)).toEqual(["Triage", "logs", "remediator", "reviewer"]);
  });

  it("makes the pod waiting while its remediator task is, even though the investigation is done", () => {
    const logs = logsDone();
    const [view] = buildPodViews([logs, fix("open")], [finding(logs.id)]);

    expect(view!.tasks[1]).toMatchObject({ agent: "remediator", status: "waiting", kind: "pending" });
    expect(view!.state).toBe("waiting");
  });

  it("makes the pod working while the run is on its remediator task", () => {
    const logs = logsDone();
    const remediation = fix("inProgress");

    const [view] = buildPodViews([logs, remediation], [finding(logs.id)], { runningTaskIds: [remediation.id] });

    expect(view!.tasks[1]).toMatchObject({ status: "working", kind: "pending" });
    expect(view!.state).toBe("working");
  });

  it("shows a remediator task that got no result as stalled, and the pod with it", () => {
    const logs = logsDone();

    const [view] = buildPodViews([logs, fix("inProgress")], [finding(logs.id)]);

    expect(view!.tasks[1]).toMatchObject({ agent: "remediator", status: "stalled", kind: "pending" });
    expect(view!.state).toBe("stalled");
  });

  it("does the same for a reviewer task that got no result", () => {
    const logs = logsDone();
    const remediation = fix("closed");

    const [view] = buildPodViews(
      [logs, remediation, review("inProgress")],
      [finding(logs.id), proposalPost(remediation.id)],
    );

    expect(view!.tasks[2]).toMatchObject({ agent: "reviewer", status: "stalled", kind: "pending" });
    expect(view!.state).toBe("stalled");
  });

  it("is done only when the remediator and the reviewer are done too", () => {
    const logs = logsDone();
    const remediation = fix("closed");

    expect(
      buildPodViews([logs, remediation, review("open")], [finding(logs.id), proposalPost(remediation.id)])[0]!.state,
    ).toBe("waiting");
    expect(
      buildPodViews([logs, remediation, review("closed")], [finding(logs.id), proposalPost(remediation.id)])[0]!.state,
    ).toBe("done");
  });

  it("calls a delivered proposal a proposal, and a delivered verdict a review, not a finding", () => {
    const logs = logsDone();
    const remediation = fix("closed");
    const verdict = review("closed");

    const [view] = buildPodViews(
      [logs, remediation, verdict],
      [finding(logs.id), proposalPost(remediation.id), proposalPost(verdict.id, "reviewer")],
    );

    expect(view!.tasks[1]).toMatchObject({ kind: "proposal", status: "done" });
    expect(view!.tasks[2]).toMatchObject({ kind: "review", status: "done" });
    expect(view!.tasks[1]).not.toHaveProperty("cause");
  });

  it("still calls it a proposal after the engineer has approved it: the approval is a post on the same task", () => {
    const logs = logsDone();
    const remediation = fix("closed");

    const [view] = buildPodViews(
      [logs, remediation],
      [finding(logs.id), proposalPost(remediation.id), proposalPost(remediation.id, "engineer")],
    );

    expect(view!.tasks[1]).toMatchObject({ kind: "proposal" });
  });

  it("keeps a closed task that left nothing behind as pending: there is nothing to draw", () => {
    const logs = logsDone();
    const [view] = buildPodViews([logs, fix("closed")], [finding(logs.id)]);

    expect(view!.tasks[1]).toMatchObject({ kind: "pending", status: "done" });
  });

  it("takes the facts of the pod from the investigation, not from the remediator's task", () => {
    const logs = logsDone();
    const [view] = buildPodViews([fix("open"), logs], [finding(logs.id)]);

    // the Triage text says no owner, and the remediator's header says Deployment/x: the pod's facts are the Triage ones
    expect(view).toMatchObject({ reason: "CrashLoopBackOff", restarts: 4 });
    expect(view!.owner).toBeUndefined();
  });

  it("still shows a remediator task whose pod has no other task, so nothing on the board is hidden", () => {
    const views = buildPodViews([fix("open", "y-5d4c8b7f9-bbbbb")], []);

    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ pod: "y-5d4c8b7f9-bbbbb", state: "waiting" });
  });

  it("keeps the two pods of the same name in two namespaces apart, whoever the task is for", () => {
    const blue = task({
      description: "Namespace: blue, Pod: w-5d4c8b7f9-aaaaa, owner: Deployment/w",
      forAgent: "remediator",
    });
    const green = task({
      description: "Namespace: green, Pod: w-5d4c8b7f9-aaaaa, owner: Deployment/w",
      forAgent: "remediator",
    });

    expect(buildPodViews([blue, green], []).map((v) => v.namespace)).toEqual(["blue", "green"]);
  });
});

// A task the board calls inProgress was claimed by an agent. Only one agent runs at a time, so it is being worked on only
// if it is the task the run is on. Any other inProgress task was given up on: the agent got no result, and nobody is
// working on it. The page says that, instead of calling it working.
describe("buildPodViews: a task that got no result", () => {
  const claimedLogs = (pod = "x-5d4c8b7f9-aaaaa") =>
    task({ description: crashed("shop", pod), forAgent: "logs", status: "inProgress", claimedBy: "logs" });

  it("is working when it is the task the run is on", () => {
    const logs = claimedLogs();
    expect(buildPodViews([logs], [], { runningTaskIds: [logs.id] })[0]!.tasks[0]!.status).toBe("working");
  });

  it("is stalled when the run is on another task", () => {
    const stuck = claimedLogs("a-5d4c8b7f9-aaaaa");
    const current = claimedLogs("b-5d4c8b7f9-bbbbb");

    const views = buildPodViews([stuck, current], [], { runningTaskIds: [current.id] });

    expect(views.map((v) => v.tasks[0]!.status)).toEqual(["stalled", "working"]);
  });

  it("is stalled when the run is on no task at all, such as between two tasks or when it has finished", () => {
    const logs = claimedLogs();
    expect(buildPodViews([logs], [])[0]!.tasks[0]!.status).toBe("stalled");
    expect(buildPodViews([logs], [], { runningTaskIds: undefined })[0]!.tasks[0]!.status).toBe("stalled");
  });

  it("is stalled when the running task is one that does not exist", () => {
    expect(buildPodViews([claimedLogs()], [], { runningTaskIds: ["nope"] })[0]!.tasks[0]!.status).toBe("stalled");
  });

  it("stays a pending task with nothing to read, and the pod is stalled", () => {
    const [view] = buildPodViews([claimedLogs()], []);

    expect(view!.tasks[0]).toMatchObject({ kind: "pending", status: "stalled" });
    expect(view!.state).toBe("stalled");
  });

  it("does not change a task that is open or closed, whatever the run is on", () => {
    const open = task({ description: crashed("shop", "o-5d4c8b7f9-ooooo"), forAgent: "logs", status: "open" });
    const closed = task({
      description: crashed("shop", "c-5d4c8b7f9-ccccc"),
      forAgent: "logs",
      status: "closed",
      claimedBy: "logs",
    });

    const views = buildPodViews([open, closed], [finding(closed.id)], { runningTaskIds: ["something-else"] });

    expect(views.map((v) => v.tasks[0]!.status)).toEqual(["waiting", "done"]);
  });

  it("makes the pod working while one of its tasks is, even if another got no result", () => {
    const stuck = claimedLogs();
    const web = task({
      description: lookupText("shop", "x-5d4c8b7f9-aaaaa"),
      forAgent: "web",
      status: "inProgress",
      claimedBy: "web",
    });

    const [view] = buildPodViews([stuck, web], [], { runningTaskIds: [web.id] });

    expect(view!.tasks.map((t) => t.status)).toEqual(["stalled", "working"]);
    expect(view!.state).toBe("working");
  });

  it("makes the pod stalled, not waiting, when a task got no result and another is only waiting", () => {
    const stuck = claimedLogs();
    const waiting = task({ description: lookupText("shop", "x-5d4c8b7f9-aaaaa"), forAgent: "web", status: "open" });

    expect(buildPodViews([stuck, waiting], [])[0]!.state).toBe("stalled");
  });

  it("shows the stalled task in the pod's steps", () => {
    const [view] = buildPodViews([claimedLogs()], []);
    expect(view!.steps).toEqual([
      { label: "Triage", status: "done" },
      { label: "logs", status: "stalled" },
    ]);
  });
});
