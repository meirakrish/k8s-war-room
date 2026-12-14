import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { triage } from "../src/agents/triage.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import { summarizePods, type PodSummary } from "../src/k8s/pods.ts";

// the pods captured from the real cluster: frontend x2 (healthy), checkout, payments, recommender
const fixture = JSON.parse(readFileSync(new URL("./fixtures/pods-shop.json", import.meta.url), "utf8"));

async function triaged(pods: PodSummary[]) {
  const board = createMemoryBoard();
  await triage(board, "shop", pods);
  return { tasks: await board.listAllTasks(), posts: await board.listAllPosts() };
}

describe("triage", () => {
  it("creates a logs task for each unhealthy pod that has run, and nothing for healthy pods", async () => {
    const { tasks } = await triaged(summarizePods(fixture));

    const logs = tasks.filter((t) => t.forAgent === "logs");
    expect(logs).toHaveLength(2);
    expect(logs[0]!.description).toContain("Pod: checkout-");
    expect(logs[1]!.description).toContain("Pod: recommender-");
    expect(tasks.every((t) => t.author === "triage")).toBe(true);
    expect(JSON.stringify(tasks)).not.toContain("frontend");
  });

  it("copies the facts into the task", async () => {
    const { tasks } = await triaged(summarizePods(fixture));

    const recommender = tasks.find((t) => t.description.includes("Pod: recommender-"))!;
    expect(recommender.description).toContain("last reason: OOMKilled");
    expect(recommender.description).toContain("last exit code: 137");
    expect(recommender.description).toContain("restart count: 4");
  });

  it("creates an events task for a pod that never started, with its error message, and invents no fields", async () => {
    const { tasks, posts } = await triaged(summarizePods(fixture));

    const events = tasks.filter((t) => t.forAgent === "events");
    expect(events).toHaveLength(1);
    const { description } = events[0]!;
    expect(description).toContain("Namespace: shop");
    expect(description).toContain("Pod: payments-");
    expect(description).toContain("reason: ImagePullBackOff");
    expect(description).toContain("nginx:1.27-alpne"); // from the container's message
    expect(description).not.toContain("exit code");
    expect(description).not.toContain("last reason");
    expect(description.length).toBeLessThanOrEqual(600); // the message is long, so it is cut
    expect(posts).toEqual([]);
  });

  it("ignores a healthy pod that restarted before", async () => {
    const restarted: PodSummary = {
      name: "web-1",
      phase: "Running",
      readyCount: 1,
      totalCount: 1,
      containers: [
        { name: "web", state: "running", ready: true, restartCount: 2, lastReason: "Unknown", lastExitCode: 255 },
      ],
    };

    expect(await triaged([restarted])).toEqual({ tasks: [], posts: [] });
  });

  it("creates an events task for a Pending pod with no container status yet, and ignores a completed pod", async () => {
    const pending: PodSummary = { name: "new-1", phase: "Pending", readyCount: 0, totalCount: 0 };
    const done: PodSummary = { name: "job-1", phase: "Succeeded", readyCount: 0, totalCount: 1 };

    const { tasks } = await triaged([pending, done]);

    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ forAgent: "events", author: "triage" });
    expect(tasks[0]!.description).toContain("Pod: new-1");
    expect(tasks[0]!.description).toContain("Pending");
  });
});

// The Remediator needs a Deployment to name, so Triage writes the owner into the task, after the phase.
describe("triage: the owner", () => {
  const crashing = (owner?: { kind: string; name: string }): PodSummary => ({
    name: "recommender-5c5b6ccfbc-chds4",
    phase: "Running",
    readyCount: 0,
    totalCount: 1,
    ...(owner && { owner }),
    containers: [
      {
        name: "app",
        state: "waiting",
        ready: false,
        reason: "CrashLoopBackOff",
        restartCount: 4,
        lastReason: "OOMKilled",
        lastExitCode: 137,
      },
    ],
  });

  it("writes the owner into the task, after the phase", async () => {
    const { tasks } = await triaged([crashing({ kind: "Deployment", name: "recommender" })]);

    expect(tasks[0]!.description).toContain("phase: Running, owner: Deployment/recommender, container: app");
  });

  it("writes nothing about the owner when the pod has none", async () => {
    const { tasks } = await triaged([crashing()]);

    expect(tasks[0]!.description).not.toContain("owner");
  });

  it("writes the owner for a pod that never started too", async () => {
    const pending: PodSummary = {
      name: "payments-5d966647dc-hp8zq",
      phase: "Pending",
      readyCount: 0,
      totalCount: 1,
      owner: { kind: "Deployment", name: "payments" },
      containers: [
        {
          name: "app",
          state: "waiting",
          ready: false,
          reason: "ImagePullBackOff",
          restartCount: 0,
          message: "not found",
        },
      ],
    };

    const { tasks } = await triaged([pending]);

    expect(tasks[0]!.forAgent).toBe("events");
    expect(tasks[0]!.description).toContain("owner: Deployment/payments");
  });

  it("keeps the facts the rest of the system reads, in the same form", async () => {
    const { tasks } = await triaged([crashing({ kind: "Deployment", name: "recommender" })]);

    expect(tasks[0]!.description).toMatch(/Namespace: shop, Pod: recommender-5c5b6ccfbc-chds4,/);
    expect(tasks[0]!.description).toContain(", reason: CrashLoopBackOff");
    expect(tasks[0]!.description).toContain("last reason: OOMKilled");
    expect(tasks[0]!.description).toContain("last exit code: 137");
    expect(tasks[0]!.description).toContain("restart count: 4");
  });
});

describe("triage: a program that could not be started", () => {
  it("goes to the events agent, although the container has restarted, because there are no logs", async () => {
    const board = createMemoryBoard();
    const container = { name: "app", ready: false, state: "waiting", restartCount: 1 } as const;

    await triage(board, "lab", [
      {
        name: "mailer-1",
        phase: "Running",
        readyCount: 0,
        totalCount: 1,
        containers: [{ ...container, reason: "RunContainerError", lastReason: "StartError", lastExitCode: 128 }],
      },
    ]);

    expect((await board.listAllTasks()).map((t) => t.forAgent)).toEqual(["events"]);
  });
});

describe("triage: a pod stuck on an init container", () => {
  const status = (name: string, over: object) => ({ name, ready: false, restartCount: 0, state: {}, ...over });
  const pod = summarizePods({
    items: [
      {
        metadata: { name: "migrator-1" },
        status: {
          phase: "Pending",
          initContainerStatuses: [
            status("fetch", { ready: true, state: { terminated: { exitCode: 0 } } }),
            status("migrate", {
              restartCount: 2,
              state: { waiting: { reason: "CrashLoopBackOff" } },
              lastState: { terminated: { exitCode: 1, reason: "Error" } },
            }),
          ],
          containerStatuses: [status("app", { state: { waiting: { reason: "PodInitializing" } } })],
        },
      },
    ],
  });

  it("names the first init container that has not finished, and counts only the app containers", () => {
    expect(pod[0]?.blockedInit?.name).toBe("migrate");
    expect(pod[0]?.totalCount).toBe(1);
  });

  it("reports that init container to the logs agent, not the containers waiting for it", async () => {
    const board = createMemoryBoard();

    await triage(board, "lab", pod);

    const [task] = await board.listAllTasks();
    expect(task?.forAgent).toBe("logs");
    expect(task?.description).toContain("init container: migrate");
    expect(task?.description).not.toContain("PodInitializing");
  });
});
