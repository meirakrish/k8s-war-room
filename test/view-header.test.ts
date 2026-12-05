import { describe, expect, it } from "vitest";
import type { NamespaceScan } from "../src/agents/scan.ts";
import { describeRun, type RunInfo } from "../src/view/header.ts";

const run = (changes: Partial<RunInfo> = {}): RunInfo => ({
  context: "minikube",
  model: "qwen3.5:9b",
  startedAt: "2026-12-06T10:00:00.000Z",
  status: "investigating",
  agent: "logs",
  scans: [
    { namespace: "billing", pods: 3, unhealthy: 2 },
    { namespace: "shop", pods: 5, unhealthy: 3 },
  ],
  ...changes,
});

// The server decides the words and the page only draws them, so what the header says can be tested here.
describe("describeRun: the headline", () => {
  it("names the cluster context, the model and how many namespaces were scanned", () => {
    const { headline } = describeRun(run());
    expect(headline).toContain("minikube");
    expect(headline).toContain("qwen3.5:9b");
    expect(headline).toMatch(/2 namespaces/);
  });

  it("says namespace, not namespaces, for one", () => {
    expect(describeRun(run({ scans: [{ namespace: "shop", pods: 5, unhealthy: 3 }] })).headline).toMatch(
      /1 namespace\b(?!s)/,
    );
  });

  it("counts a namespace that could not be scanned too: it was in the scan", () => {
    const scans: NamespaceScan[] = [
      { namespace: "locked", pods: 0, unhealthy: 0, error: "forbidden" },
      { namespace: "shop", pods: 5, unhealthy: 3 },
    ];
    expect(describeRun(run({ scans })).headline).toMatch(/2 namespaces/);
  });

  it("still names the context and the model before the scan has started", () => {
    const { headline } = describeRun(run({ status: "scanning", scans: [] }));
    expect(headline).toContain("minikube");
    expect(headline).toContain("qwen3.5:9b");
  });

  it("does not fail when the context or the model is not known", () => {
    expect(() => describeRun(run({ context: "", model: "" }))).not.toThrow();
  });
});

describe("describeRun: what Triage checked", () => {
  it("adds up the pods and the unhealthy pods over every namespace", () => {
    expect(describeRun(run()).checked).toBe("8 pods checked, 5 unhealthy");
  });

  it("says pod, not pods, for one", () => {
    const scans = [{ namespace: "shop", pods: 1, unhealthy: 0 }];
    expect(describeRun(run({ scans })).checked).toBe("1 pod checked, 0 unhealthy");
  });

  it("does not count a namespace that could not be scanned", () => {
    const scans: NamespaceScan[] = [
      { namespace: "locked", pods: 0, unhealthy: 0, error: "forbidden" },
      { namespace: "shop", pods: 5, unhealthy: 3 },
    ];
    expect(describeRun(run({ scans })).checked).toBe("5 pods checked, 3 unhealthy");
  });

  it("says nothing has been checked yet before the scan", () => {
    expect(describeRun(run({ status: "scanning", scans: [] })).checked).toBe("no pods checked yet");
  });
});

describe("describeRun: the namespaces", () => {
  it("gives one line for each namespace, in the order scanned, with its pods and unhealthy pods", () => {
    expect(describeRun(run()).namespaces).toEqual([
      { namespace: "billing", text: "3 pods, 2 unhealthy", failed: false },
      { namespace: "shop", text: "5 pods, 3 unhealthy", failed: false },
    ]);
  });

  it("says why a namespace could not be scanned, and marks it as failed", () => {
    const scans: NamespaceScan[] = [{ namespace: "locked", pods: 0, unhealthy: 0, error: "pods is forbidden" }];
    expect(describeRun(run({ scans })).namespaces).toEqual([
      { namespace: "locked", text: "could not be scanned: pods is forbidden", failed: true },
    ]);
  });

  it("has no lines before the scan", () => {
    expect(describeRun(run({ status: "scanning", scans: [] })).namespaces).toEqual([]);
  });
});

describe("describeRun: the state", () => {
  it("says the scan is going on while it is", () => {
    expect(describeRun(run({ status: "scanning", scans: [] })).state).toMatch(/scanning/i);
  });

  it("says which agent is working while the agents are", () => {
    const { state } = describeRun(run({ status: "investigating", agent: "web" }));
    expect(state).toMatch(/investigating/i);
    expect(state).toContain("web");
  });

  it("says investigating even when no agent is named yet", () => {
    expect(describeRun(run({ status: "investigating", agent: undefined })).state).toMatch(/investigating/i);
  });

  it("says the run is finished once it is, and no longer names an agent", () => {
    const { state } = describeRun(run({ status: "finished", agent: "web" }));
    expect(state).toMatch(/finished/i);
    expect(state).not.toContain("web");
  });
});

describe("describeRun", () => {
  it("returns plain text only: the page draws it as text, so nothing is escaped or changed", () => {
    const scans: NamespaceScan[] = [
      { namespace: "shop", pods: 1, unhealthy: 1, error: "<img src=x onerror=alert(1)>" },
    ];
    expect(describeRun(run({ scans })).namespaces[0]!.text).toContain("<img src=x onerror=alert(1)>");
  });

  it("does not change what it is given", () => {
    const input = run();
    const copy = structuredClone(input);
    describeRun(input);
    expect(input).toEqual(copy);
  });
});

// The cluster panel: the version and the nodes. They come from getClusterInfo, and either may be missing.
describe("describeRun: the cluster", () => {
  const cluster = {
    version: "v1.37.0",
    nodes: [{ name: "minikube", roles: ["control-plane"], ready: true }],
    problems: [],
  };

  it("gives the version as the cluster writes it", () => {
    expect(describeRun(run({ cluster })).cluster.version).toBe("v1.37.0");
  });

  it("says how many nodes are ready out of how many there are", () => {
    expect(describeRun(run({ cluster })).cluster.nodes).toBe("1 / 1 ready");

    const three = {
      ...cluster,
      nodes: [
        { name: "a", roles: ["control-plane"], ready: true },
        { name: "b", roles: [], ready: true },
        { name: "c", roles: [], ready: false },
      ],
    };
    expect(describeRun(run({ cluster: three })).cluster.nodes).toBe("2 / 3 ready");
  });

  it("says unknown when the nodes could not be listed", () => {
    const info = { version: "v1.37.0", problems: ['Could not read the nodes of context "minikube": forbidden'] };
    const { cluster: header } = describeRun(run({ cluster: info }));
    expect(header.nodes).toBe("unknown");
    expect(header.version).toBe("v1.37.0");
  });

  it("says unknown when the version could not be read", () => {
    expect(describeRun(run({ cluster: { nodes: cluster.nodes, problems: ["x"] } })).cluster.version).toBe("unknown");
  });

  it("says a cluster with no nodes has 0 / 0 ready, which is not the same as not knowing", () => {
    expect(describeRun(run({ cluster: { version: "v1.37.0", nodes: [], problems: [] } })).cluster.nodes).toBe(
      "0 / 0 ready",
    );
  });

  it("passes on what could not be read, so the page can say so", () => {
    const problems = ['Could not read the nodes of context "minikube": forbidden'];
    expect(describeRun(run({ cluster: { version: "v1.37.0", problems } })).cluster.problems).toEqual(problems);
  });

  it("says unknown, with nothing else, before the cluster has been asked", () => {
    expect(describeRun(run()).cluster).toEqual({ version: "unknown", nodes: "unknown", problems: [] });
  });

  it("does not change what it is given", () => {
    const input = run({ cluster });
    const copy = structuredClone(input);
    describeRun(input);
    expect(input).toEqual(copy);
  });
});
