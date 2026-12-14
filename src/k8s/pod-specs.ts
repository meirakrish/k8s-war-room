// The containers of each unhealthy pod's Deployment (image, CPU and memory), for the page's sidebar.
import type { ContainerSpecSummary, WorkloadSummary } from "./workload.ts";

export type PodSpecs = Record<string, ContainerSpecSummary[]>;

/**
 * Reads the Deployment behind each pod, once for each Deployment, keyed `namespace/name`. One that cannot be read is
 * left out: the page shows less, and the run goes on.
 */
export async function collectPodSpecs(
  pods: readonly { namespace: string; owner?: { kind: string; name: string } }[],
  read: (namespace: string, deployment: string) => Promise<WorkloadSummary>,
): Promise<PodSpecs> {
  const specs: PodSpecs = {};
  for (const { namespace, owner } of pods) {
    const key = `${namespace}/${owner?.name}`;
    if (owner?.kind !== "Deployment" || Object.hasOwn(specs, key)) continue;
    try {
      specs[key] = (await read(namespace, owner.name)).containers;
    } catch {
      // left out
    }
  }
  return specs;
}

/** When each pod of a `kubectl get pods -o json` list started, keyed `namespace/name`. A pod never started has none. */
export function startTimes(namespace: string, podList: unknown): Record<string, string> {
  const items = (podList as { items?: { metadata?: { name?: unknown }; status?: { startTime?: unknown } }[] }).items;
  const times: Record<string, string> = {};
  for (const { metadata, status } of items ?? []) {
    if (typeof metadata?.name === "string" && typeof status?.startTime === "string") {
      times[`${namespace}/${metadata.name}`] = status.startTime;
    }
  }
  return times;
}
