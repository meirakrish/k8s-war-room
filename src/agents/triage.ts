// Triage puts tasks on the board. It is plain code, not a model: which pods are unhealthy, which of them have logs,
// and what is known about them are all facts in the pod summary. A model got each of these wrong when it did them.

import { truncateMiddle } from "@meirakrish/llm-kit";
import type { Board } from "../board/types.ts";
import type { ContainerSummary, PodSummary } from "../k8s/pods.ts";
import type { ServiceSummary } from "../k8s/services.ts";
import type { WorkerName } from "./workers.ts";

const MAX_TEXT = 500;

/** A completed pod is done, not broken. A Pending pod may have no containers listed yet, and is still not healthy. */
const isUnhealthy = (pod: PodSummary): boolean =>
  pod.phase !== "Succeeded" && (pod.phase === "Pending" || pod.readyCount < pod.totalCount);

/** The runtime could not start the program at all. It wrote no log, and the events hold the runtime's error. */
const couldNotStart = (c: ContainerSummary): boolean =>
  c.reason === "RunContainerError" || c.lastReason === "StartError";

/** True if the container has run at least once, so it has logs to read. */
const hasRun = (c: ContainerSummary): boolean =>
  !couldNotStart(c) &&
  (c.state === "running" || c.state === "terminated" || c.restartCount > 0 || c.lastReason !== undefined);

/** Only the facts the cluster reported. A field it did not report is left out, never filled in. */
function facts(c: ContainerSummary, label = "container"): string {
  const fields: [string, string | number | undefined][] = [
    [label, c.name],
    ["state", c.state],
    ["reason", c.reason],
    ["exit code", c.exitCode],
    ["last reason", c.lastReason],
    ["last exit code", c.lastExitCode],
    ["restart count", c.restartCount],
  ];
  return fields
    .filter(([, value]) => value !== undefined)
    .map(([label, value]) => `${label}: ${value}`)
    .join(", ");
}

/**
 * For every unhealthy pod, one task: for the logs agent if one of its containers has run, otherwise for the events
 * agent, because there are no logs to read and the events say why it never started. Healthy pods get nothing.
 */
export async function triage(board: Board, namespace: string, pods: readonly PodSummary[]): Promise<void> {
  for (const pod of pods.filter(isUnhealthy)) {
    // While an init container has not finished, the others are only waiting for it: it is the one to report.
    const init = pod.blockedInit;
    const label = init ? "init container" : "container";
    const broken = init ? [init] : (pod.containers ?? []).filter((c) => !c.ready);
    const ran = broken.filter(hasRun);
    const where = `Namespace: ${namespace}, Pod: ${pod.name}`;

    // For a pod that never started, the container's message holds the registry or runtime error.
    const known =
      ran.length > 0
        ? ran.map((c) => facts(c, label))
        : broken.map((c) => [facts(c, label), c.message && `message: "${c.message}"`].filter(Boolean).join(", "));
    const details = known.join("; ") || "no container status yet";

    // The Remediator needs a Deployment to name, so the owner is written into the task, after the phase.
    const owner = pod.owner ? `, owner: ${pod.owner.kind}/${pod.owner.name}` : "";
    const description = `${where}, phase: ${pod.phase}${owner}, ${details}`;
    const forAgent: WorkerName = ran.length > 0 ? "logs" : "events";
    await board.addTask("triage", truncateMiddle(description, MAX_TEXT), forAgent);
  }
}

/** One task for each Service that no pod is behind (see `unmatchedServices`), for the services agent. */
export async function triageServices(
  board: Board,
  namespace: string,
  services: readonly ServiceSummary[],
): Promise<void> {
  for (const { name, selector } of services) {
    const labels = Object.entries(selector)
      .map(([key, value]) => `${key}=${value}`)
      .join(" ");
    const description = `Namespace: ${namespace}, Service: ${name}, reason: NoMatchingPods, selector: ${labels}`;
    await board.addTask("triage", truncateMiddle(description, MAX_TEXT), "services");
  }
}
