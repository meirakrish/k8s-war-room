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
