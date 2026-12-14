import { describe, expect, it } from "vitest";
import { collectPodSpecs, startTimes } from "../src/k8s/pod-specs.ts";

const owner = (name: string, kind = "Deployment") => ({ namespace: "shop", owner: { kind, name } });

describe("collectPodSpecs", () => {
  it("reads each Deployment once, and leaves out what is not one or cannot be read", async () => {
    const asked: string[] = [];
    const specs = await collectPodSpecs(
      [owner("web"), owner("web"), owner("db", "StatefulSet"), owner("gone"), { namespace: "shop" }],
      async (namespace, name) => {
        asked.push(name);
        if (name === "gone") throw new Error("not found");
        return { kind: "Deployment", name, namespace, replicas: 1, containers: [{ name: "app", image: "nginx" }] };
      },
    );

    expect(asked).toEqual(["web", "gone"]);
    expect(specs).toEqual({ "shop/web": [{ name: "app", image: "nginx" }] });
  });
});

describe("startTimes", () => {
  it("keys each started pod by namespace and name, and leaves out one that never started", () => {
    const list = {
      items: [
        { metadata: { name: "a" }, status: { startTime: "2026-12-01T00:00:00Z" } },
        { metadata: { name: "b" }, status: {} },
      ],
    };

    expect(startTimes("shop", list)).toEqual({ "shop/a": "2026-12-01T00:00:00Z" });
  });
});
