import { readFileSync } from "node:fs";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getClusterInfo, summarizeNodes, summarizeVersion } from "../src/k8s/cluster.ts";

// Real output captured from minikube: `kubectl get --raw /version` and `kubectl get nodes -o json`.
const versionPath = new URL("./fixtures/version.json", import.meta.url).pathname;
const nodesPath = new URL("./fixtures/nodes.json", import.meta.url).pathname;
const versionJson = JSON.parse(readFileSync(versionPath, "utf8"));
const nodesJson = JSON.parse(readFileSync(nodesPath, "utf8"));

/** The part of a node that matters: its name, its role labels and its Ready condition. */
const node = (name: string, options: { roles?: string[]; ready?: "True" | "False" | "Unknown" | null } = {}) => ({
  metadata: {
    name,
    labels: Object.fromEntries([
      ["kubernetes.io/hostname", name],
      ...(options.roles ?? []).map((r) => [`node-role.kubernetes.io/${r}`, ""]),
    ]),
  },
  status: {
    conditions: [
      { type: "MemoryPressure", status: "False" },
      ...(options.ready === null ? [] : [{ type: "Ready", status: options.ready ?? "True" }]),
    ],
  },
});

describe("summarizeVersion", () => {
  it("gives the Kubernetes version from the real output", () => {
    expect(summarizeVersion(versionJson)).toBe("v1.37.0");
  });

  it("gives the version as the cluster writes it, with its extras", () => {
    expect(summarizeVersion({ gitVersion: "v1.30.2-gke.1587003" })).toBe("v1.30.2-gke.1587003");
  });

  it.each([{}, { major: "1", minor: "37" }, { gitVersion: "" }, { gitVersion: 137 }, null, "v1.37.0", []])(
    "throws when there is no version string: %j",
    (input) => {
      expect(() => summarizeVersion(input)).toThrow();
    },
  );
});

describe("summarizeNodes", () => {
  it("gives the node of the real output: its name, its role and that it is ready", () => {
    expect(summarizeNodes(nodesJson)).toEqual([{ name: "minikube", roles: ["control-plane"], ready: true }]);
  });

  it("reads the roles from the node-role.kubernetes.io/ labels, and none from other labels", () => {
    const [summary] = summarizeNodes({ items: [node("n1", { roles: ["control-plane", "etcd"] })] });
    expect(summary!.roles.sort()).toEqual(["control-plane", "etcd"]);
  });

  it("gives no roles for a worker node, which has no role label", () => {
    expect(summarizeNodes({ items: [node("worker-1")] })).toEqual([{ name: "worker-1", roles: [], ready: true }]);
  });

  it("says a node is ready only when its Ready condition is True", () => {
    const list = {
      items: [node("a", { ready: "True" }), node("b", { ready: "False" }), node("c", { ready: "Unknown" })],
    };
    expect(summarizeNodes(list).map((n) => n.ready)).toEqual([true, false, false]);
  });

  it("says a node is not ready when it reports no Ready condition at all", () => {
    expect(summarizeNodes({ items: [node("a", { ready: null })] })[0]!.ready).toBe(false);
  });

  it("copes with a node that has no labels and no conditions", () => {
    expect(summarizeNodes({ items: [{ metadata: { name: "bare" } }] })).toEqual([
      { name: "bare", roles: [], ready: false },
    ]);
  });

  it("sorts the nodes by name, so the list does not jump around", () => {
    const list = { items: [node("worker-2"), node("control-1", { roles: ["control-plane"] }), node("worker-1")] };
    expect(summarizeNodes(list).map((n) => n.name)).toEqual(["control-1", "worker-1", "worker-2"]);
  });

  it("skips an item that has no name, instead of failing", () => {
    expect(summarizeNodes({ items: [{ metadata: {} }, {}, node("a")] }).map((n) => n.name)).toEqual(["a"]);
  });

  it("gives an empty list for a cluster that reports no nodes", () => {
    expect(summarizeNodes({ items: [] })).toEqual([]);
  });

  it("throws for something that is not a node list", () => {
    expect(() => summarizeNodes({})).toThrow();
    expect(() => summarizeNodes(null)).toThrow();
    expect(() => summarizeNodes("text")).toThrow();
  });
});

/** Puts a fake `kubectl` first in PATH. It records every call, then prints a file or fails, by which command it is. */
async function useFakeKubectl(answers: {
  version: { prints: string } | { failsWith: string };
  nodes: { prints: string } | { failsWith: string };
}) {
  const dir = await mkdtemp(join(tmpdir(), "fake-kubectl-"));
  const callsFile = join(dir, "calls");
  const answer = (a: { prints: string } | { failsWith: string }) =>
    "prints" in a ? `cat '${a.prints}'` : `printf '%s\\n' '${a.failsWith}' >&2; exit 1`;
  const script = [
    "#!/bin/sh",
    `printf '%s\\n' "$*" >> '${callsFile}'`,
    'case "$*" in',
    `  *--raw*) ${answer(answers.version)} ;;`,
    `  *) ${answer(answers.nodes)} ;;`,
    "esac",
  ].join("\n");
  await writeFile(join(dir, "kubectl"), script + "\n");
  await chmod(join(dir, "kubectl"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  return async () => (await readFile(callsFile, "utf8")).trim().split("\n").sort();
}

describe("getClusterInfo", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("asks the cluster for its version and its nodes, read-only, in the given context", async () => {
    const callsOf = await useFakeKubectl({ version: { prints: versionPath }, nodes: { prints: nodesPath } });

    await getClusterInfo({ context: "minikube" });

    expect(await callsOf()).toEqual(["--context minikube get --raw /version", "--context minikube get nodes -o json"]);
  });

  it("gives the version and the nodes, with no problems, when both calls work", async () => {
    await useFakeKubectl({ version: { prints: versionPath }, nodes: { prints: nodesPath } });

    expect(await getClusterInfo({ context: "minikube" })).toEqual({
      version: "v1.37.0",
      nodes: [{ name: "minikube", roles: ["control-plane"], ready: true }],
      problems: [],
    });
  });

  it("still gives the version when the nodes cannot be listed, and says why", async () => {
    await useFakeKubectl({
      version: { prints: versionPath },
      nodes: { failsWith: 'Error from server (Forbidden): nodes is forbidden: User "dev" cannot list' },
    });

    const info = await getClusterInfo({ context: "staging" });

    expect(info.version).toBe("v1.37.0");
    expect(info.nodes).toBeUndefined();
    expect(info.problems).toHaveLength(1);
    expect(info.problems[0]).toMatch(/nodes/i);
    expect(info.problems[0]).toMatch(/forbidden/i);
  });

  it("still gives the nodes when the version cannot be read, and says why", async () => {
    await useFakeKubectl({
      version: { failsWith: "Error: the server rejected our request" },
      nodes: { prints: nodesPath },
    });

    const info = await getClusterInfo({ context: "staging" });

    expect(info.version).toBeUndefined();
    expect(info.nodes).toHaveLength(1);
    expect(info.problems).toHaveLength(1);
    expect(info.problems[0]).toMatch(/version/i);
  });

  it("does not throw when neither call works: it gives nothing, and two problems", async () => {
    await useFakeKubectl({
      version: { failsWith: "Unable to connect to the server" },
      nodes: { failsWith: "Unable to connect to the server" },
    });

    const info = await getClusterInfo({ context: "gone" });

    expect(info.version).toBeUndefined();
    expect(info.nodes).toBeUndefined();
    expect(info.problems).toHaveLength(2);
  });

  it("names the context in each problem, so a reader knows which cluster it was about", async () => {
    await useFakeKubectl({ version: { failsWith: "boom" }, nodes: { failsWith: "boom" } });

    const info = await getClusterInfo({ context: "staging" });

    for (const problem of info.problems) expect(problem).toContain("staging");
  });

  it("reports output it cannot read as a problem, not as a crash", async () => {
    const garbage = join(await mkdtemp(join(tmpdir(), "garbage-")), "out.txt");
    await writeFile(garbage, "this is not json");
    await useFakeKubectl({ version: { prints: garbage }, nodes: { prints: garbage } });

    const info = await getClusterInfo({ context: "minikube" });

    expect(info.version).toBeUndefined();
    expect(info.nodes).toBeUndefined();
    expect(info.problems).toHaveLength(2);
  });
});
