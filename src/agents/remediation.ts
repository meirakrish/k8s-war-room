// Once everything is known about a pod, code puts one task for the Remediator on the board. The Remediator sees only the
// task text, so it carries the cause, the evidence and, marked unverified, what the web lookup suggested.
import { truncateMiddle } from "@meirakrish/llm-kit";
import type { Board } from "../board/types.ts";
import { buildPodViews, type PodView } from "../view/pods.ts";

const MAX_PART = 500;

const NAMESPACE = /Namespace: ([^,\s]+)/;
const POD = /Pod: ([^,\s]+)/;
const DEPLOYMENT = /owner: Deployment\/([^,\s]+)/;

/**
 * The namespace and the Deployment a remediation task is about, from the first line of its description. A task that does
 * not name a namespace, a pod and a Deployment gives nothing, so a proposal is never aimed at a guess.
 */
export function remediationTarget(description: string): { namespace: string; workload: string } | undefined {
  const head = description.split("\n")[0] ?? "";
  const namespace = NAMESPACE.exec(head)?.[1];
  const workload = DEPLOYMENT.exec(head)?.[1];
  return namespace && POD.test(head) && workload ? { namespace, workload } : undefined;
}

const keyOf = (description: string): string | undefined => {
  const head = description.split("\n")[0] ?? "";
  const namespace = NAMESPACE.exec(head)?.[1];
  const pod = POD.exec(head)?.[1];
  return namespace && pod ? `${namespace}/${pod}` : undefined;
};

const IMAGE_PROBLEMS = new Set(["ImagePullBackOff", "ErrImagePull", "InvalidImageName"]);

/**
 * Could a command fix this pod? Only two kinds of change can become a command: a memory limit, and an image. The pod's own
 * facts say whether either fits: it was killed for memory (OOMKilled, or exit code 137, a kill), or it cannot start because
 * of its image. Any other cause is an application error, such as a missing setting or a database that cannot be reached, and
 * no command fixes that, so a model is not asked.
 */
function commandCouldFix(pod: PodView): boolean {
  const memoryKill = pod.reason === "OOMKilled" || pod.lastReason === "OOMKilled" || pod.exitCode === 137;
  const imageProblem = pod.reason !== undefined && IMAGE_PROBLEMS.has(pod.reason);
  return memoryKill || imageProblem;
}

function describePod(pod: PodView): string | undefined {
  const finding = pod.tasks.find((task) => task.kind === "finding");
  const hypothesis = pod.tasks.find((task) => task.kind === "hypothesis");
  if (
    !finding?.cause ||
    /^not determined/i.test(finding.cause) ||
    pod.owner?.kind !== "Deployment" ||
    !commandCouldFix(pod)
  ) {
    return undefined;
  }

  return [
    `Namespace: ${pod.namespace}, Pod: ${pod.pod}, owner: Deployment/${pod.owner.name}`,
    `Cause: ${truncateMiddle(finding.cause, MAX_PART)}`,
    `Evidence: ${truncateMiddle(finding.evidence ?? "", MAX_PART)}`,
    ...(hypothesis?.explanation
      ? [`Web hypothesis (unverified): ${truncateMiddle(hypothesis.explanation, MAX_PART)}`]
      : []),
  ].join("\n");
}

/**
 * For each pod whose investigation is done (every one of its tasks, including a web lookup), puts one task for the
 * remediator on the board. A pod gets one only if a Deployment owns it, its cause is known and a command could fix it (a
 * memory kill or an image problem: see `commandCouldFix`), and never a second one.
 * Returns the new tasks' ids, in the order the pods came.
 */
export async function createRemediationTasks(board: Board): Promise<string[]> {
  const tasks = await board.listAllTasks();
  const asked = new Set(tasks.filter((task) => task.forAgent === "remediator").map((task) => keyOf(task.description)));

  const created: string[] = [];
  for (const pod of buildPodViews(tasks, await board.listAllPosts())) {
    const description = pod.state === "done" ? describePod(pod) : undefined;
    if (!description || asked.has(`${pod.namespace}/${pod.pod}`)) {
      continue;
    }
    created.push(await board.addTask("remediation", description, "remediator"));
  }
  return created;
}
