import { describe, expect, it } from "vitest";
import { scanNamespaces } from "../src/agents/scan.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import { podLabels, summarizeServices, unmatchedServices } from "../src/k8s/services.ts";
import { buildPodViews } from "../src/view/pods.ts";

const service = (name: string, selector?: Record<string, string>, type = "ClusterIP") => ({
  metadata: { name },
  spec: { type, ...(selector && { selector }) },
});

const pods = podLabels({
  items: [
    { metadata: { name: "front-1", labels: { app: "frontend" } }, status: { phase: "Running" } },
    { metadata: { name: "job-1", labels: { app: "job" } }, status: { phase: "Succeeded" } },
  ],
});

describe("unmatchedServices", () => {
  const services = summarizeServices({
    items: [
      service("front", { app: "frontend" }),
      service("typo", { app: "front-end" }),
      service("done", { app: "job" }),
      service("manual"),
      service("alias", { app: "x" }, "ExternalName"),
    ],
  });

  it("gives the Services no running pod is behind, and skips those that select none by label", () => {
    expect(unmatchedServices(services, pods).map((s) => s.name)).toEqual(["typo", "done"]);
  });

  it("puts one task for each on the board, and the page shows it apart from the pods", async () => {
    const board = createMemoryBoard();

    const [scan] = await scanNamespaces({
      board,
      namespaces: ["lab"],
      listPods: async () => [],
      listUnmatched: async () => [{ name: "typo", selector: { app: "front-end" } }],
    });

    expect(scan).toMatchObject({ unhealthy: 0, services: 1 });
    expect(buildPodViews(await board.listAllTasks(), [])[0]).toMatchObject({
      namespace: "lab",
      pod: "service/typo",
      reason: "NoMatchingPods",
      selector: "app=front-end",
    });
  });
});
