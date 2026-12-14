// What the page's header says about the run. The server decides the words and the page only draws them as text, so
// this is plain TypeScript that can be tested without a browser.
import type { NamespaceScan } from "../agents/scan.ts";
import type { ClusterInfo } from "../k8s/cluster.ts";
import type { PodSpecs } from "../k8s/pod-specs.ts";

export type RunStatus = "scanning" | "investigating" | "finished";

/** What is known about the run. It is not on the board, so the script tells the view server as it goes. */
export interface RunInfo {
  /** The kubectl context being investigated. */
  context: string;
  model: string;
  /** When the run started, as an ISO date. */
  startedAt: string;
  status: RunStatus;
  /** The engineer pressed Stop: the tasks already running finish, and no new one starts. */
  stopRequested?: boolean | undefined;
  /** Why a rescan could not be done. */
  error?: string | undefined;
  /** The agent working right now, while the status is `investigating`. */
  agent?: string | undefined;
  /** The tasks being worked on right now. A task the board calls inProgress that is not one of them got no result. */
  taskIds?: string[] | undefined;
  /** One entry for each namespace Triage went through, in order. Empty until the scan is done. */
  scans: NamespaceScan[];
  /** The containers of the unhealthy pods' Deployments, keyed `namespace/name`. */
  workloads?: PodSpecs | undefined;
  /** When each pod started, keyed `namespace/name`. */
  podStarts?: Record<string, string> | undefined;
  /** The cluster's version and nodes. Absent until the cluster has been asked. */
  cluster?: ClusterInfo | undefined;
}

export interface RunHeader {
  /** The cluster, the model and how many namespaces were scanned. */
  headline: string;
  /** What Triage checked, over all the namespaces it could scan. */
  checked: string;
  /** What the team is doing right now. */
  state: string;
  namespaces: { namespace: string; text: string; failed: boolean }[];
  /** The cluster panel. A part that is not known says `unknown`. */
  cluster: {
    version: string;
    /** How many nodes are ready out of how many there are. */
    nodes: string;
    /** What could not be read, and why. */
    problems: string[];
  };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

export function describeRun(run: RunInfo): RunHeader {
  const scanned = run.scans.filter((scan) => !scan.error);
  const pods = scanned.reduce((sum, scan) => sum + scan.pods, 0);
  const unhealthy = scanned.reduce((sum, scan) => sum + scan.unhealthy, 0);

  const headline = [
    run.context || "unknown cluster",
    run.model || "unknown model",
    ...(run.scans.length > 0 ? [plural(run.scans.length, "namespace")] : []),
  ].join(" · ");

  const usual = {
    scanning: "scanning namespaces",
    investigating: run.agent ? `investigating: ${run.agent} is working` : "investigating",
    finished: run.error ? `the rescan failed: ${run.error}` : "finished",
  }[run.status];
  const stopped = run.status === "finished" ? "stopped" : "stopping: finishing the current tasks";
  const state = run.stopRequested && !run.error ? stopped : usual;

  const nodes = run.cluster?.nodes;

  return {
    headline,
    checked: run.scans.length === 0 ? "no pods checked yet" : `${plural(pods, "pod")} checked, ${unhealthy} unhealthy`,
    state,
    namespaces: run.scans.map((scan) =>
      scan.error
        ? { namespace: scan.namespace, text: `could not be scanned: ${scan.error}`, failed: true }
        : {
            namespace: scan.namespace,
            text:
              `${plural(scan.pods, "pod")}, ${scan.unhealthy} unhealthy` +
              (scan.services ? `, ${plural(scan.services, "Service")} with no pods` : ""),
            failed: false,
          },
    ),
    cluster: {
      version: run.cluster?.version ?? "unknown",
      nodes: nodes ? `${nodes.filter((node) => node.ready).length} / ${nodes.length} ready` : "unknown",
      problems: run.cluster?.problems ?? [],
    },
  };
}
