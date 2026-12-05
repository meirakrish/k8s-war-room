import { readFileSync } from "node:fs";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listNamespaces, summarizeNamespaces } from "../src/k8s/namespaces.ts";

// Real output captured from minikube: default, kube-node-lease, kube-public, kube-system, shop.
const fixturePath = new URL("./fixtures/namespaces.json", import.meta.url).pathname;
const namespaceList = JSON.parse(readFileSync(fixturePath, "utf8"));

/** The part of `kubectl get namespaces -o json` that matters: a list of items with a name each. */
const listOf = (...names: string[]) => ({ items: names.map((name) => ({ metadata: { name } })) });

describe("summarizeNamespaces", () => {
  it("gives the namespaces to scan from the real output, and leaves the system ones out", () => {
    expect(summarizeNamespaces(namespaceList)).toEqual(["default", "shop"]);
  });

  it.each(["kube-system", "kube-public", "kube-node-lease"])("leaves out %s", (name) => {
    expect(summarizeNamespaces(listOf("shop", name))).toEqual(["shop"]);
  });

  it("leaves out any namespace that starts with kube-, a prefix Kubernetes reserves", () => {
    expect(summarizeNamespaces(listOf("kube-flannel", "shop"))).toEqual(["shop"]);
  });

  it("keeps a namespace that only looks similar, such as kubernetes-dashboard or my-kube-app", () => {
    expect(summarizeNamespaces(listOf("kubernetes-dashboard", "my-kube-app", "kubectl"))).toEqual([
      "kubectl",
      "kubernetes-dashboard",
      "my-kube-app",
    ]);
  });

  it("keeps default, where people deploy when they name nothing", () => {
    expect(summarizeNamespaces(listOf("default"))).toEqual(["default"]);
  });

  it("sorts the names, so a scan always goes in the same order", () => {
    expect(summarizeNamespaces(listOf("shop", "billing", "default"))).toEqual(["billing", "default", "shop"]);
  });

  it("gives an empty list when there is nothing to scan", () => {
    expect(summarizeNamespaces(listOf())).toEqual([]);
    expect(summarizeNamespaces(listOf("kube-system", "kube-public"))).toEqual([]);
  });

  it("skips an item that has no name, instead of failing", () => {
    expect(summarizeNamespaces({ items: [{ metadata: {} }, {}, { metadata: { name: "shop" } }] })).toEqual(["shop"]);
  });

  it("returns names that pass the namespace rules the tools check", () => {
    for (const name of summarizeNamespaces(namespaceList)) expect(name).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
  });

  it("throws for something that is not a namespace list", () => {
    expect(() => summarizeNamespaces({})).toThrow();
    expect(() => summarizeNamespaces(null)).toThrow();
    expect(() => summarizeNamespaces("text")).toThrow();
  });
});

/** Puts a fake `kubectl` first in PATH. It records its arguments, then prints the file or fails. */
async function useFakeKubectl(behavior: { prints: string } | { failsWith: string }) {
  const dir = await mkdtemp(join(tmpdir(), "fake-kubectl-"));
  const argsFile = join(dir, "args");
  const body = "prints" in behavior ? `cat '${behavior.prints}'` : `printf '%s\\n' '${behavior.failsWith}' >&2\nexit 1`;
  await writeFile(join(dir, "kubectl"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n${body}\n`);
  await chmod(join(dir, "kubectl"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  return async () => (await readFile(argsFile, "utf8")).trim().split("\n");
}

describe("listNamespaces", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("asks kubectl for the namespaces as JSON, in the given context, and returns the ones to scan", async () => {
    const argsOf = await useFakeKubectl({ prints: fixturePath });

    expect(await listNamespaces({ context: "minikube" })).toEqual(["default", "shop"]);
    expect(await argsOf()).toEqual(["--context", "minikube", "get", "namespaces", "-o", "json"]);
  });

  it("fails with a message that says the namespaces could not be listed, and names the context and the reason", async () => {
    await useFakeKubectl({
      failsWith: 'Error from server (Forbidden): namespaces is forbidden: User "dev" cannot list',
    });

    const error = await listNamespaces({ context: "staging" }).catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/Could not list the namespaces/);
    expect((error as Error).message).toContain("staging");
    expect((error as Error).message).toMatch(/forbidden/i);
  });
});
