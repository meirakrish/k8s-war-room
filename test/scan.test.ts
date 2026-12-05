import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { scanNamespaces } from "../src/agents/scan.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import { summarizePods, type PodSummary } from "../src/k8s/pods.ts";

// The pods captured from the real cluster: frontend x2 (healthy), checkout, payments, recommender (unhealthy).
const shopPods = summarizePods(JSON.parse(readFileSync(new URL("./fixtures/pods-shop.json", import.meta.url), "utf8")));

const healthy = (name: string): PodSummary => ({ name, phase: "Running", readyCount: 1, totalCount: 1 });
const crashing = (name: string): PodSummary => ({
  name,
  phase: "Running",
  readyCount: 0,
  totalCount: 1,
  containers: [
    {
      name: "app",
      state: "waiting",
      ready: false,
      reason: "CrashLoopBackOff",
      restartCount: 3,
      lastReason: "Error",
      lastExitCode: 1,
    },
  ],
});

/** A `listPods` that answers from a table of namespace to pods, and remembers how it was called. */
const listing = (table: Record<string, PodSummary[] | Error>) =>
  vi.fn(async (namespace: string) => {
    const answer = table[namespace];
    if (answer instanceof Error) throw answer;
    return answer ?? [];
  });

describe("scanNamespaces", () => {
  it("runs Triage for every namespace, and each task names its own namespace", async () => {
    const board = createMemoryBoard();
    const listPods = listing({ shop: shopPods, billing: [crashing("worker-5d4c8b7f9-abcde")] });

    await scanNamespaces({ board, namespaces: ["billing", "shop"], listPods });

    const tasks = await board.listAllTasks();
    expect(tasks).toHaveLength(4); // 3 unhealthy in shop, 1 in billing
    expect(tasks.filter((t) => t.description.includes("Namespace: shop,"))).toHaveLength(3);
    expect(tasks.filter((t) => t.description.includes("Namespace: billing,"))).toHaveLength(1);
    expect(tasks.every((t) => t.author === "triage")).toBe(true);
  });

  it("lists the pods of one namespace at a time, in the order given, and never asks for all namespaces", async () => {
    const listPods = listing({});

    await scanNamespaces({ board: createMemoryBoard(), namespaces: ["billing", "default", "shop"], listPods });

    expect(listPods.mock.calls.map(([namespace]) => namespace)).toEqual(["billing", "default", "shop"]);
  });

  it("goes through the namespaces one after another, not all at once", async () => {
    let running = 0;
    let most = 0;
    const listPods = vi.fn(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return [];
    });

    await scanNamespaces({ board: createMemoryBoard(), namespaces: ["a", "b", "c"], listPods });

    expect(most).toBe(1);
  });

  it("reports, for each namespace, how many pods it checked and how many were unhealthy", async () => {
    const listPods = listing({ shop: shopPods, billing: [healthy("api-6d4cf56db6-xk2lq")], empty: [] });

    const scans = await scanNamespaces({
      board: createMemoryBoard(),
      namespaces: ["shop", "billing", "empty"],
      listPods,
    });

    expect(scans).toEqual([
      { namespace: "shop", pods: 5, unhealthy: 3 },
      { namespace: "billing", pods: 1, unhealthy: 0 },
      { namespace: "empty", pods: 0, unhealthy: 0 },
    ]);
  });

  it("creates no tasks for a namespace with only healthy pods, or with no pods", async () => {
    const board = createMemoryBoard();
    const listPods = listing({ billing: [healthy("api-6d4cf56db6-xk2lq")], empty: [] });

    await scanNamespaces({ board, namespaces: ["billing", "empty"], listPods });

    expect(await board.listAllTasks()).toEqual([]);
  });

  it("gives two tasks for pods with the same name in different namespaces, one for each namespace", async () => {
    const board = createMemoryBoard();
    const listPods = listing({ blue: [crashing("web-6d4cf56db6-xk2lq")], green: [crashing("web-6d4cf56db6-xk2lq")] });

    await scanNamespaces({ board, namespaces: ["blue", "green"], listPods });

    const tasks = await board.listAllTasks();
    expect(tasks).toHaveLength(2);
    expect(tasks.map((t) => t.description.match(/Namespace: (\w+),/)?.[1]).sort()).toEqual(["blue", "green"]);
  });

  it("keeps going when one namespace cannot be listed, and says which one failed and why", async () => {
    const board = createMemoryBoard();
    const listPods = listing({
      locked: new Error("pods is forbidden: User dev cannot list pods in the namespace locked"),
      billing: [crashing("worker-5d4c8b7f9-abcde")],
    });

    const scans = await scanNamespaces({ board, namespaces: ["locked", "billing"], listPods });

    expect(scans[0]).toMatchObject({ namespace: "locked", pods: 0, unhealthy: 0 });
    expect(scans[0]!.error).toMatch(/forbidden/);
    expect(scans[1]).toEqual({ namespace: "billing", pods: 1, unhealthy: 1 });
    expect((await board.listAllTasks()).map((t) => t.description)).toEqual([
      expect.stringContaining("Namespace: billing,"),
    ]);
  });

  it("has no error field for a namespace that was scanned fine", async () => {
    const scans = await scanNamespaces({
      board: createMemoryBoard(),
      namespaces: ["shop"],
      listPods: listing({ shop: [] }),
    });
    expect(scans[0]).not.toHaveProperty("error");
  });

  it("does nothing, and returns an empty list, when there are no namespaces", async () => {
    const board = createMemoryBoard();
    const listPods = listing({});

    expect(await scanNamespaces({ board, namespaces: [], listPods })).toEqual([]);
    expect(listPods).not.toHaveBeenCalled();
    expect(await board.listAllTasks()).toEqual([]);
  });

  it("counts only the tasks of this scan as unhealthy pods, even when the board already has tasks", async () => {
    const board = createMemoryBoard();
    await board.addTask("triage", "Namespace: earlier, Pod: old-6d4cf56db6-xk2lq", "logs");

    const scans = await scanNamespaces({
      board,
      namespaces: ["billing"],
      listPods: listing({ billing: [crashing("w-1-aaaaa")] }),
    });

    expect(scans).toEqual([{ namespace: "billing", pods: 1, unhealthy: 1 }]);
  });
});
