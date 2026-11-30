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

    expect(tasks).toHaveLength(2);
    expect(tasks[0]!.description).toContain("Pod: checkout-");
    expect(tasks[1]!.description).toContain("Pod: recommender-");
    expect(tasks.every((t) => t.author === "triage" && t.forAgent === "logs")).toBe(true);
    expect(JSON.stringify(tasks)).not.toContain("frontend");
  });

  it("copies the facts into the task", async () => {
    const { tasks } = await triaged(summarizePods(fixture));

    expect(tasks[1]!.description).toContain("last reason: OOMKilled");
    expect(tasks[1]!.description).toContain("last exit code: 137");
    expect(tasks[1]!.description).toContain("restart count: 4");
  });

  it("posts, without a task, for a pod that never started, and invents no fields", async () => {
    const { tasks, posts } = await triaged(summarizePods(fixture));

    expect(JSON.stringify(tasks)).not.toContain("payments");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.text).toContain("Pod: payments-");
    expect(posts[0]!.evidence).toContain("reason: ImagePullBackOff");
    expect(posts[0]!.evidence).toContain("nginx:1.27-alpne");
    expect(posts[0]!.evidence).not.toContain("exit code");
    expect(posts[0]!.evidence).not.toContain("last reason");
    expect(posts[0]!.evidence.length).toBeLessThanOrEqual(600);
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

  it("posts for a Pending pod with no container status yet, and ignores a completed pod", async () => {
    const pending: PodSummary = { name: "new-1", phase: "Pending", readyCount: 0, totalCount: 0 };
    const done: PodSummary = { name: "job-1", phase: "Succeeded", readyCount: 0, totalCount: 1 };

    const { tasks, posts } = await triaged([pending, done]);

    expect(tasks).toEqual([]);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.text).toContain("new-1");
  });
});
