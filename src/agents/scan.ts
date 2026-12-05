// A scan: Triage run once for each namespace, one after another, onto the same board.
import type { Board } from "../board/types.ts";
import type { PodSummary } from "../k8s/pods.ts";
import { triage } from "./triage.ts";

/** What one namespace turned out to hold. `error` is set only when its pods could not be listed. */
export interface NamespaceScan {
  namespace: string;
  /** How many pods were checked. */
  pods: number;
  /** How many of them were unhealthy, which is how many tasks Triage created for the namespace. */
  unhealthy: number;
  error?: string;
}

/**
 * Runs Triage for every namespace in order, one at a time. A namespace whose pods cannot be listed (for example for
 * lack of permission) is reported in its entry and skipped, so one locked namespace does not stop the scan.
 */
export async function scanNamespaces(opts: {
  board: Board;
  namespaces: readonly string[];
  /** Lists the pods of one namespace. */
  listPods: (namespace: string) => Promise<readonly PodSummary[]>;
}): Promise<NamespaceScan[]> {
  const scans: NamespaceScan[] = [];

  for (const namespace of opts.namespaces) {
    let pods: readonly PodSummary[];
    try {
      pods = await opts.listPods(namespace);
    } catch (error) {
      scans.push({ namespace, pods: 0, unhealthy: 0, error: error instanceof Error ? error.message : String(error) });
      continue;
    }

    const before = (await opts.board.listAllTasks()).length;
    await triage(opts.board, namespace, pods);
    const after = (await opts.board.listAllTasks()).length;

    scans.push({ namespace, pods: pods.length, unhealthy: after - before });
  }

  return scans;
}
