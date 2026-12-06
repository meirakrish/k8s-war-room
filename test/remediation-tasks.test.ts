import { describe, expect, it } from "vitest";
import { createRemediationTasks, remediationTarget } from "../src/agents/remediation.ts";
import { WORKER_NAMES } from "../src/agents/workers.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { Board } from "../src/board/types.ts";

// Once everything is known about a pod, code puts one task for the Remediator on the board. The Remediator sees only the
// task text, so it carries the cause, the evidence and, marked unverified, what the web lookup suggested.

const triageText = (
  namespace: string,
  pod: string,
  owner: string | undefined,
  details = "reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 9",
) =>
  `Namespace: ${namespace}, Pod: ${pod}, phase: Running${owner ? `, owner: ${owner}` : ""}, container: app, state: waiting, ${details}`;

interface Pod {
  namespace?: string;
  pod?: string;
  owner?: string | undefined;
  agent?: "logs" | "events";
  cause?: string;
  evidence?: string;
  /** The web lookup: absent for none, "done" with an explanation, or "open" for one still to do. */
  web?: { state: "done"; explanation: string } | { state: "open" } | { state: "inProgress" };
  /** Leave the first task not done. */
  unfinished?: "open" | "inProgress";
  /** The facts about the pod's state in the task text, after the container: its reason, last reason, exit code and so on. */
  details?: string;
}

/** Puts a pod's tasks and posts on the board the way a real run does. */
async function investigated(board: Board, options: Pod = {}) {
  const { namespace = "shop", pod = "recommender-5c5b6ccfbc-9h2j9", agent = "logs", web, unfinished } = options;
  const owner = "owner" in options ? options.owner : "Deployment/recommender";
  const cause = options.cause ?? "The container was killed for exceeding its memory limit.";
  const evidence =
    options.evidence ?? 'reason OOMKilled, exit code 137, restart count 9, last log line "loading model..."';

  const first = await board.addTask("triage", triageText(namespace, pod, owner, options.details), agent);
  if (unfinished !== "open") {
    await board.claimTask(agent, first);
    if (!unfinished) {
      await board.addPost(
        agent,
        "finding",
        `Cause: ${cause}\nNot visible: the memory limit and the usage`,
        evidence,
        first,
      );
      await board.completeTask(agent, first);
    }
  }

  if (web) {
    const lookup = await board.addTask(
      "lookup",
      `Namespace: ${namespace}, Pod: ${pod}\nSearch the web for an explanation of this error: x`,
      "web",
    );
    if (web.state !== "open") {
      await board.claimTask("web", lookup);
      if (web.state === "done") {
        await board.addPost(
          "web",
          "hypothesis",
          `Explanation: ${web.explanation}\nNot verified: whether this pod is affected`,
          "https://example.com/a, https://example.com/b",
          lookup,
        );
        await board.completeTask("web", lookup);
      }
    }
  }
}

const remediationTasks = async (board: Board) =>
  (await board.listAllTasks()).filter((t) => t.forAgent === "remediator");

describe("createRemediationTasks", () => {
  it("puts one open task for the remediator on the board for a pod whose investigation is done", async () => {
    const board = createMemoryBoard();
    await investigated(board);

    const ids = await createRemediationTasks(board);

    const [task, ...others] = await remediationTasks(board);
    expect(others).toHaveLength(0);
    expect(ids).toEqual([task!.id]);
    expect(task).toMatchObject({ status: "open", author: "remediation", forAgent: "remediator" });
  });

  it("writes the namespace, the pod and the owner, the cause and the evidence into the task", async () => {
    const board = createMemoryBoard();
    await investigated(board);

    await createRemediationTasks(board);

    const { description } = (await remediationTasks(board))[0]!;
    expect(description).toContain("Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, owner: Deployment/recommender");
    expect(description).toContain("The container was killed for exceeding its memory limit.");
    expect(description).toContain("reason OOMKilled, exit code 137");
  });

  it("adds what the web lookup suggested, and says it is unverified", async () => {
    const board = createMemoryBoard();
    await investigated(board, {
      web: { state: "done", explanation: "The sources suggest the limit is too low for the model it loads." },
    });

    await createRemediationTasks(board);

    const { description } = (await remediationTasks(board))[0]!;
    expect(description).toContain("The sources suggest the limit is too low for the model it loads.");
    expect(description).toMatch(/unverified/i);
  });

  it("leaves the web part out when there was no lookup", async () => {
    const board = createMemoryBoard();
    await investigated(board);

    await createRemediationTasks(board);

    expect((await remediationTasks(board))[0]!.description).not.toMatch(/web|unverified/i);
  });

  it("makes a task for a pod that never started too, from the events agent's finding", async () => {
    const board = createMemoryBoard();
    await investigated(board, {
      agent: "events",
      pod: "payments-5d966647dc-xvrzs",
      owner: "Deployment/payments",
      details: 'reason: ImagePullBackOff, restart count: 0, message: "not found"',
      cause: "The image cannot be pulled: the tag does not exist.",
      evidence: 'reason ImagePullBackOff, image "nginx:1.27-alpne", message "not found"',
    });

    await createRemediationTasks(board);

    expect((await remediationTasks(board))[0]!.description).toContain("owner: Deployment/payments");
  });

  it("makes one task for each pod, in the order the pods came, and returns their ids", async () => {
    const board = createMemoryBoard();
    await investigated(board, { pod: "a-5d4c8b7f9-aaaaa", owner: "Deployment/a" });
    await investigated(board, { pod: "b-5d4c8b7f9-bbbbb", owner: "Deployment/b" });

    const ids = await createRemediationTasks(board);

    const tasks = await remediationTasks(board);
    expect(ids).toEqual(tasks.map((t) => t.id));
    expect(tasks.map((t) => remediationTarget(t.description)?.workload)).toEqual(["a", "b"]);
  });

  it("makes one for each namespace when the same pod name is in two of them", async () => {
    const board = createMemoryBoard();
    await investigated(board, { namespace: "blue", pod: "web-6d4cf56db6-xk2lq", owner: "Deployment/web" });
    await investigated(board, { namespace: "green", pod: "web-6d4cf56db6-xk2lq", owner: "Deployment/web" });

    await createRemediationTasks(board);

    expect((await remediationTasks(board)).map((t) => remediationTarget(t.description)?.namespace).sort()).toEqual([
      "blue",
      "green",
    ]);
  });

  it("makes only one task for a pod, however often it is asked", async () => {
    const board = createMemoryBoard();
    await investigated(board);

    const first = await createRemediationTasks(board);
    const second = await createRemediationTasks(board);

    expect(first).toHaveLength(1);
    expect(second).toEqual([]);
    expect(await remediationTasks(board)).toHaveLength(1);
  });

  it("does not take a pod whose name only starts like another's for the same pod", async () => {
    const board = createMemoryBoard();
    await investigated(board, { pod: "api-5d4c8b7f9-abcde", owner: "Deployment/api" });
    await createRemediationTasks(board);
    await investigated(board, { pod: "api-5d4c8b7f9-abcdef", owner: "Deployment/api" });

    const ids = await createRemediationTasks(board);

    expect(ids).toHaveLength(1);
    expect(await remediationTasks(board)).toHaveLength(2);
  });

  it.each(["open", "inProgress"] as const)("waits while the first task is %s", async (unfinished) => {
    const board = createMemoryBoard();
    await investigated(board, { unfinished });

    expect(await createRemediationTasks(board)).toEqual([]);
  });

  it.each([{ state: "open" }, { state: "inProgress" }] as const)("waits while the web lookup is %j", async (web) => {
    const board = createMemoryBoard();
    await investigated(board, { web });

    expect(await createRemediationTasks(board)).toEqual([]);
  });

  it("makes the task once the unfinished work is done", async () => {
    const board = createMemoryBoard();
    await investigated(board, { web: { state: "open" } });
    expect(await createRemediationTasks(board)).toEqual([]);

    const [lookup] = (await board.listAllTasks()).filter((t) => t.forAgent === "web");
    await board.claimTask("web", lookup!.id);
    await board.addPost(
      "web",
      "hypothesis",
      "Explanation: too low\nNot verified: x",
      "https://example.com/a",
      lookup!.id,
    );
    await board.completeTask("web", lookup!.id);

    expect(await createRemediationTasks(board)).toHaveLength(1);
  });

  it.each([
    ["a DaemonSet", "DaemonSet/kube-proxy"],
    ["a node", "Node/minikube"],
    ["a StatefulSet", "StatefulSet/db"],
    ["a ReplicaSet no Deployment made", "ReplicaSet/standalone"],
    ["nothing", undefined],
  ])("makes no task for a pod owned by %s: the proposals are about Deployments", async (_what, owner) => {
    const board = createMemoryBoard();
    await investigated(board, { owner });

    expect(await createRemediationTasks(board)).toEqual([]);
  });

  it.each(["not determined: the logs could not be read.", "Not determined: the tools do not show it"])(
    "makes no task when the cause is %j: there is nothing to propose a fix for",
    async (cause) => {
      const board = createMemoryBoard();
      await investigated(board, { cause });

      expect(await createRemediationTasks(board)).toEqual([]);
    },
  );

  it("cuts a long cause, evidence and explanation, so the task stays a size a model can read", async () => {
    const board = createMemoryBoard();
    await investigated(board, {
      cause: "c".repeat(500),
      evidence: "e".repeat(500),
      web: { state: "done", explanation: "w".repeat(500) },
    });

    await createRemediationTasks(board);

    expect((await remediationTasks(board))[0]!.description.length).toBeLessThan(2000);
  });

  it("does nothing for an empty board", async () => {
    expect(await createRemediationTasks(createMemoryBoard())).toEqual([]);
  });

  it("does not change the tasks that were already there", async () => {
    const board = createMemoryBoard();
    await investigated(board);
    const before = await board.listAllTasks();

    await createRemediationTasks(board);

    const after = (await board.listAllTasks()).filter((t) => t.forAgent !== "remediator");
    expect(after).toEqual(before);
  });
});

// A model is asked only when a command could fix the pod. The pod's own facts say so: a memory kill (a memory limit can be
// raised) or an image problem (an image or a tag can be changed). Any other cause is an application error, such as a missing
// setting or a database that cannot be reached, and no command fixes that, so asking a model only costs time and risks a
// proposal that fixes nothing. Those pods get no remediation task and no proposal.
describe("createRemediationTasks: only when a command could fix the pod", () => {
  const withDetails = async (details: string, agent: "logs" | "events" = "logs") => {
    const board = createMemoryBoard();
    await investigated(board, { details, agent });
    return createRemediationTasks(board);
  };

  it.each([
    [
      "the last run was OOMKilled",
      "reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 9",
    ],
    ["the pod is OOMKilled now", "reason: OOMKilled, exit code 137, restart count: 9"],
    [
      "the exit code is 137, which is a kill, whatever the reason says",
      "reason: CrashLoopBackOff, last reason: Error, last exit code: 137, restart count: 9",
    ],
  ])("makes a task when %s", async (_why, details) => {
    expect(await withDetails(details)).toHaveLength(1);
  });

  it.each(["ImagePullBackOff", "ErrImagePull", "InvalidImageName"])(
    "makes a task for a pod that never started because of %s",
    async (reason) => {
      expect(await withDetails(`reason: ${reason}, restart count: 0, message: "not found"`, "events")).toHaveLength(1);
    },
  );

  it.each([
    [
      "an application that exits with an error",
      "reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 5",
    ],
    ["another exit code", "reason: CrashLoopBackOff, last reason: Error, last exit code: 2, restart count: 5"],
    ["a pod that is pending for another reason", "reason: ContainerCreating, restart count: 0"],
    ["a pod that cannot be scheduled", "reason: Unschedulable, restart count: 0"],
    ["a container that fails its start", "reason: CreateContainerConfigError, restart count: 0"],
    ["a pod with nothing known about it", "restart count: 0"],
  ])("makes no task for %s: no command fixes it", async (_why, details) => {
    expect(await withDetails(details)).toEqual([]);
  });

  it("does not mistake the words OOMKilled or 137 in a message for a memory kill", async () => {
    expect(
      await withDetails(
        'reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 5, message: "see OOMKilled and 137 in the docs"',
      ),
    ).toEqual([]);
  });

  it("asks only for the pods a command could fix when a namespace has several kinds", async () => {
    const board = createMemoryBoard();
    await investigated(board, { pod: "a-5d4c8b7f9-aaaaa", owner: "Deployment/a" });
    await investigated(board, {
      pod: "b-5d4c8b7f9-bbbbb",
      owner: "Deployment/b",
      details: "reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 5",
    });
    await investigated(board, {
      pod: "c-5d4c8b7f9-ccccc",
      owner: "Deployment/c",
      agent: "events",
      details: 'reason: ImagePullBackOff, restart count: 0, message: "not found"',
    });

    await createRemediationTasks(board);

    const tasks = await remediationTasks(board);
    expect(tasks.map((t) => remediationTarget(t.description)?.workload)).toEqual(["a", "c"]);
  });

  it("still waits for the investigation of a pod it would ask about", async () => {
    const board = createMemoryBoard();
    await investigated(board, { unfinished: "inProgress" });

    expect(await createRemediationTasks(board)).toEqual([]);
  });
});

describe("remediationTarget", () => {
  it("reads the namespace and the Deployment from a remediation task", async () => {
    const board = createMemoryBoard();
    await investigated(board);
    await createRemediationTasks(board);

    expect(remediationTarget((await remediationTasks(board))[0]!.description)).toEqual({
      namespace: "shop",
      workload: "recommender",
    });
  });

  it("reads them from the task's header, not from text further down that could say anything", () => {
    const description = [
      "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, owner: Deployment/recommender",
      "Cause: see Namespace: kube-system, Pod: x, owner: Deployment/coredns",
    ].join("\n");
    expect(remediationTarget(description)).toEqual({ namespace: "shop", workload: "recommender" });
  });

  it.each([
    "",
    "Namespace: shop, Pod: p-5d4c8b7f9-aaaaa, phase: Running",
    "Namespace: shop, Pod: kube-proxy-x, owner: DaemonSet/kube-proxy",
    "Pod: p-5d4c8b7f9-aaaaa, owner: Deployment/p",
    "Namespace: shop, owner: Deployment/p",
  ])("gives nothing for %j", (description) => {
    expect(remediationTarget(description)).toBeUndefined();
  });
});

describe("WORKER_NAMES", () => {
  it("includes remediator, so a task can be for it", () => {
    expect(WORKER_NAMES).toContain("remediator");
  });
});
