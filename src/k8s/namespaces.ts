import { kubectl } from "./kubectl.ts";

/** Kubernetes reserves the `kube-` prefix for its own namespaces: kube-system, kube-public, kube-node-lease, ... */
const SYSTEM_PREFIX = "kube-";

/**
 * The namespaces to scan, from the parsed output of `kubectl get namespaces -o json`: every namespace that is not a
 * system one, sorted by name so a scan always goes in the same order. Throws if the input is not a namespace list.
 */
export function summarizeNamespaces(list: unknown): string[] {
  const items = (list as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) {
    throw new Error("not a namespace list: it has no items");
  }

  return items
    .map((item: { metadata?: { name?: unknown } } | null) => item?.metadata?.name)
    .filter((name): name is string => typeof name === "string" && !name.startsWith(SYSTEM_PREFIX))
    .sort();
}

/** Asks the cluster for its namespaces and returns the ones to scan. Read-only, like every cluster call. */
export async function listNamespaces(opts: { context: string }): Promise<string[]> {
  let output: string;
  try {
    output = await kubectl(["get", "namespaces", "-o", "json"], opts);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not list the namespaces of context "${opts.context}": ${reason}`);
  }
  return summarizeNamespaces(JSON.parse(output));
}
