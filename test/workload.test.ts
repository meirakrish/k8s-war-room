import { readFileSync } from "node:fs";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workloadTool } from "../src/k8s/tools.ts";
import { summarizeWorkload } from "../src/k8s/workload.ts";

// Real output captured from minikube: the Deployments of the shop namespace (checkout, frontend, gateway, payments,
// recommender). The Remediator reads them to see an image and a memory limit before it proposes a change.
const deployments = JSON.parse(readFileSync(new URL("./fixtures/deployments-shop.json", import.meta.url), "utf8")) as {
  items: { metadata: { name: string } }[];
};
const deployment = (name: string) => deployments.items.find((d) => d.metadata.name === name)!;

describe("summarizeWorkload", () => {
  it("gives a Deployment's name, namespace, replicas and containers", () => {
    expect(summarizeWorkload(deployment("recommender"))).toEqual({
      kind: "Deployment",
      name: "recommender",
      namespace: "shop",
      replicas: 1,
      containers: [{ name: "app", image: "python:3.13-alpine", memoryRequest: "32Mi", memoryLimit: "64Mi" }],
    });
  });

  it("gives the image as it is written, even when it is wrong: that is what the Remediator has to see", () => {
    expect(summarizeWorkload(deployment("payments")).containers[0]!.image).toBe("nginx:1.27-alpne");
  });

  it("leaves out a memory limit and a request that the container does not set", () => {
    const [container] = summarizeWorkload(deployment("checkout")).containers;
    expect(container).toEqual({ name: "app", image: "busybox:1.37" });
    expect(Object.keys(container!)).not.toContain("memoryLimit");
  });

  it("reads a limit and a request that are set separately", () => {
    const [container] = summarizeWorkload(deployment("frontend")).containers;
    expect(container).toMatchObject({ name: "nginx", memoryRequest: "16Mi", memoryLimit: "64Mi" });
    expect(summarizeWorkload(deployment("frontend")).replicas).toBe(2);
  });

  it("gives every container of a Deployment that has several", () => {
    const two = {
      kind: "Deployment",
      metadata: { name: "web", namespace: "shop" },
      spec: {
        replicas: 3,
        template: {
          spec: {
            containers: [
              { name: "app", image: "app:1", resources: { limits: { memory: "256Mi" } } },
              { name: "sidecar", image: "proxy:2" },
            ],
          },
        },
      },
    };
    expect(summarizeWorkload(two).containers).toEqual([
      { name: "app", image: "app:1", memoryLimit: "256Mi" },
      { name: "sidecar", image: "proxy:2" },
    ]);
  });

  it("says one replica when the Deployment does not say, as Kubernetes does", () => {
    const bare = {
      kind: "Deployment",
      metadata: { name: "w", namespace: "n" },
      spec: { template: { spec: { containers: [] } } },
    };
    expect(summarizeWorkload(bare).replicas).toBe(1);
  });

  it("never gives an environment variable: its value may be a secret", () => {
    const withEnv = {
      kind: "Deployment",
      metadata: { name: "w", namespace: "n" },
      spec: {
        template: {
          spec: {
            containers: [
              {
                name: "app",
                image: "app:1",
                env: [{ name: "DATABASE_URL", value: "postgres://admin:hunter2@db/prod" }],
                envFrom: [{ secretRef: { name: "app-secrets" } }],
              },
            ],
          },
        },
      },
    };
    const text = JSON.stringify(summarizeWorkload(withEnv));
    expect(text).not.toMatch(/hunter2|postgres|DATABASE_URL|app-secrets|env/);
  });

  it("gives only the fields it is meant to, from the whole of a real Deployment", () => {
    const text = JSON.stringify(summarizeWorkload(deployment("recommender")));
    expect(text).not.toMatch(/managedFields|resourceVersion|uid|creationTimestamp|annotations|status/);
  });

  it.each([{}, null, "text", [], { kind: "StatefulSet", metadata: { name: "db" }, spec: {} }, { kind: "Deployment" }])(
    "throws when it is not a Deployment: %j",
    (input) => {
      expect(() => summarizeWorkload(input)).toThrow();
    },
  );
});

/** Puts a fake `kubectl` first in PATH. It records its arguments, then prints a file or fails. */
async function useFakeKubectl(behavior: { prints: string } | { failsWith: string }) {
  const dir = await mkdtemp(join(tmpdir(), "fake-kubectl-"));
  const argsFile = join(dir, "args");
  const body = "prints" in behavior ? `cat '${behavior.prints}'` : `printf '%s\n' '${behavior.failsWith}' >&2\nexit 1`;
  await writeFile(join(dir, "kubectl"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n${body}\n`);
  await chmod(join(dir, "kubectl"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  return { argsOf: async () => (await readFile(argsFile, "utf8")).trim().split("\n"), dir };
}

async function oneDeploymentFile(name: string) {
  const dir = await mkdtemp(join(tmpdir(), "deployment-"));
  const path = join(dir, `${name}.json`);
  await writeFile(path, JSON.stringify(deployment(name)));
  return path;
}

describe("get_workload tool", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is called get_workload and has a description for the model", () => {
    const tool = workloadTool({ context: "minikube" });
    expect(tool.name).toBe("get_workload");
    expect(tool.description.length).toBeGreaterThan(40);
  });

  it("reads one Deployment with kubectl get, read-only, in the given context and namespace", async () => {
    const { argsOf } = await useFakeKubectl({ prints: await oneDeploymentFile("recommender") });

    await workloadTool({ context: "minikube" }).invoke({ namespace: "shop", deployment: "recommender" });

    expect(await argsOf()).toEqual([
      "--context",
      "minikube",
      "get",
      "deployment",
      "recommender",
      "-n",
      "shop",
      "-o",
      "json",
    ]);
  });

  it("returns the summary as text, with the image and the memory limit", async () => {
    await useFakeKubectl({ prints: await oneDeploymentFile("recommender") });

    const out = String(
      await workloadTool({ context: "minikube" }).invoke({ namespace: "shop", deployment: "recommender" }),
    );

    expect(JSON.parse(out)).toMatchObject({
      name: "recommender",
      containers: [{ name: "app", image: "python:3.13-alpine", memoryLimit: "64Mi" }],
    });
  });

  it.each([
    ["a namespace that is a flag", { namespace: "--all-namespaces", deployment: "recommender" }],
    ["a namespace with a semicolon", { namespace: "shop; ls", deployment: "recommender" }],
    ["a deployment with a slash", { namespace: "shop", deployment: "deployment/recommender" }],
    ["a deployment in capitals", { namespace: "shop", deployment: "Recommender" }],
    ["a deployment that is a flag", { namespace: "shop", deployment: "-o" }],
    ["no deployment", { namespace: "shop" }],
    ["no namespace", { deployment: "recommender" }],
  ])("rejects %s, and does not run kubectl", async (_why, input) => {
    const { dir } = await useFakeKubectl({ prints: await oneDeploymentFile("recommender") });

    await expect(workloadTool({ context: "minikube" }).invoke(input as never)).rejects.toThrow();
    await expect(readFile(join(dir, "args"), "utf8")).rejects.toThrow();
  });

  it("fails with kubectl's reason when the Deployment cannot be read", async () => {
    await useFakeKubectl({ failsWith: 'Error from server (NotFound): deployments.apps "nope" not found' });

    await expect(
      workloadTool({ context: "minikube" }).invoke({ namespace: "shop", deployment: "nope" }),
    ).rejects.toThrow(/not found/i);
  });
});
