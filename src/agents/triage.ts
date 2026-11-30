// Triage puts work on the board. It is plain code, not a model: which pods are unhealthy, which of them have logs,
// and what is known about them are all facts in the pod summary. A model got each of these wrong when it did them.

import { truncateMiddle } from "@meirakrish/llm-kit";
import type { Board } from "../board/types.ts";
import type { ContainerSummary, PodSummary } from "../k8s/pods.ts";

const MAX_TEXT = 500;

/** A completed pod is done, not broken. A Pending pod may have no containers listed yet, and is still not healthy. */
const isUnhealthy = (pod: PodSummary): boolean =>
  pod.phase !== "Succeeded" && (pod.phase === "Pending" || pod.readyCount < pod.totalCount);

/** True if the container has run at least once, so it has logs to read. */
const hasRun = (c: ContainerSummary): boolean =>
  c.state === "running" || c.state === "terminated" || c.restartCount > 0 || c.lastReason !== undefined;

/** Only the facts the cluster reported. A field it did not report is left out, never filled in. */
function facts(c: ContainerSummary): string {
  const fields: [string, string | number | undefined][] = [
    ["container", c.name],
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
 * For every unhealthy pod: a task for the logs agent if one of its containers has run, otherwise a post, because there
 * are no logs to read. Healthy pods get nothing.
 */
export async function triage(board: Board, namespace: string, pods: readonly PodSummary[]): Promise<void> {
  for (const pod of pods.filter(isUnhealthy)) {
    const broken = (pod.containers ?? []).filter((c) => !c.ready);
    const ran = broken.filter(hasRun);
    const where = `Namespace: ${namespace}, Pod: ${pod.name}`;

    if (ran.length > 0) {
      const description = `${where}, ${ran.map(facts).join("; ")}`;
      await board.addTask("triage", truncateMiddle(description, MAX_TEXT), "logs");
      continue;
    }

    const evidence = broken.map((c) => [facts(c), c.message && `message: "${c.message}"`].filter(Boolean).join(", "));
    await board.addPost(
      "triage",
      "finding",
      `${where} never started (phase ${pod.phase}), so there are no logs to read.`,
      truncateMiddle(evidence.join("; ") || `phase: ${pod.phase}, no container status yet`, MAX_TEXT),
    );
  }
}
