import { kubectl } from "./kubectl.ts";

export interface NodeSummary {
  name: string;
  /** From the node-role.kubernetes.io/<role> labels. A worker has none. */
  roles: string[];
  /** True only when the node's Ready condition is True. */
  ready: boolean;
}

export interface ClusterInfo {
  /** The Kubernetes version, as the cluster writes it. Left out when it could not be read. */
  version?: string;
  /** Left out when the nodes could not be listed, for example for lack of permission. */
  nodes?: NodeSummary[];
  /** What could not be read, and why. Empty when everything could. */
  problems: string[];
}

const ROLE_LABEL = "node-role.kubernetes.io/";

/** The version from the parsed output of `kubectl get --raw /version`. Throws if it has none. */
export function summarizeVersion(version: unknown): string {
  const gitVersion = (version as { gitVersion?: unknown } | null)?.gitVersion;
  if (typeof gitVersion !== "string" || gitVersion === "") {
    throw new Error("not a version: it has no gitVersion");
  }
  return gitVersion;
}

interface RawNode {
  metadata?: { name?: unknown; labels?: Record<string, unknown> };
  status?: { conditions?: { type?: unknown; status?: unknown }[] };
}

/** The nodes from the parsed output of `kubectl get nodes -o json`, sorted by name. Throws if it is not a node list. */
export function summarizeNodes(list: unknown): NodeSummary[] {
  const items = (list as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) {
    throw new Error("not a node list: it has no items");
  }

  return items
    .filter(
      (item: RawNode | null): item is RawNode & { metadata: { name: string } } =>
        typeof item?.metadata?.name === "string",
    )
    .map((item) => ({
      name: item.metadata.name,
      roles: Object.keys(item.metadata.labels ?? {})
        .filter((label) => label.startsWith(ROLE_LABEL))
        .map((label) => label.slice(ROLE_LABEL.length)),
      ready: (item.status?.conditions ?? []).some((c) => c.type === "Ready" && c.status === "True"),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Asks the cluster for its version and its nodes. Each is read on its own and a failure of one does not hide the other:
 * a user may be allowed to read the version and not to list nodes. What could not be read is left out and explained in
 * `problems`, so this never throws.
 */
export async function getClusterInfo(opts: { context: string }): Promise<ClusterInfo> {
  const problems: string[] = [];

  async function read<T>(what: string, args: string[], summarize: (parsed: unknown) => T): Promise<T | undefined> {
    try {
      return summarize(JSON.parse(await kubectl(args, opts)));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      problems.push(`Could not read the ${what} of context "${opts.context}": ${reason}`);
      return undefined;
    }
  }

  const version = await read("version", ["get", "--raw", "/version"], summarizeVersion);
  const nodes = await read("nodes", ["get", "nodes", "-o", "json"], summarizeNodes);

  return {
    ...(version !== undefined && { version }),
    ...(nodes !== undefined && { nodes }),
    problems,
  };
}
