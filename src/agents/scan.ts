// A scan: Triage run once for each namespace, one after another, onto the same board.
import type { Board } from "../board/types.ts";
import type { PodSummary } from "../k8s/pods.ts";
import type { ServiceSummary } from "../k8s/services.ts";
import { triage, triageServices } from "./triage.ts";

/** What one namespace turned out to hold. `error` is set only when its pods could not be listed. */
export interface NamespaceScan {
  namespace: string;
  /** How many pods were checked. */
  pods: number;
  /** How many of them were unhealthy, which is how many tasks Triage created for the namespace. */
  unhealthy: number;
  error?: string;
  /** How many Services have no pod behind them. Left out when there are none. */
  services?: number;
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
  /** The Services of one namespace that no pod is behind. */
  listUnmatched?: (namespace: string) => Promise<readonly ServiceSummary[]>;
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

    // Services that cannot be listed are left out, and the namespace's pods are still investigated.
    const unmatched = (await opts.listUnmatched?.(namespace).catch(() => [])) ?? [];
    await triageServices(opts.board, namespace, unmatched);

    scans.push({
      namespace,
      pods: pods.length,
      unhealthy: after - before,
      ...(unmatched.length > 0 && { services: unmatched.length }),
    });
  }

  return scans;
}
