// Checks that code can make on a proposal, so a small model is not trusted with them. They compare the proposal with the
// Deployment as it is now. A failed check turns the Reviewer's verdict into a block, whatever the model said.
import type { Board } from "../board/types.ts";
import type { WorkloadSummary } from "../k8s/workload.ts";
import { proposalTaskOf } from "../agents/review.ts";
import { proposalFromPost, type Proposal } from "./proposal.ts";
import type { Review } from "./review.ts";

const UNITS: Record<string, number> = {
  "": 1,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
};

/** A Kubernetes memory quantity as bytes (`64Mi`, `1G`, `1048576`), or undefined if it is not one this reads. */
export function parseMemory(quantity: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|k|K|M|G|T)?$/.exec(quantity);
  return match ? Number(match[1]) * UNITS[match[2] ?? ""]! : undefined;
}

/** What is wrong with the proposal, compared with the Deployment as it is now. Empty when nothing is wrong. */
export function checkProposal(proposal: Proposal, workload: WorkloadSummary): string[] {
  const problems: string[] = [];
  if (proposal.workload !== workload.name) {
    problems.push(`the proposal is for ${proposal.workload}, but the Deployment read is ${workload.name}`);
  }
  const { change } = proposal;
  if (change.action === "manual") return problems;

  const container = workload.containers.find((candidate) => candidate.name === change.container);
  if (!container) {
    const names = workload.containers.map((candidate) => candidate.name).join(", ");
    problems.push(`container ${change.container} is not in the Deployment, which has: ${names}`);
    return problems;
  }

  if (change.action === "set_image" && change.image === container.image) {
    problems.push(`the image ${change.image} is the one container ${change.container} already has`);
  }
  if (change.action === "set_memory_limit" && container.memoryLimit) {
    const current = parseMemory(container.memoryLimit);
    // a limit that cannot be read is not guessed at
    if (current !== undefined && parseMemory(change.memory)! <= current) {
      problems.push(
        `the new memory limit ${change.memory} is not higher than the current limit ${container.memoryLimit}`,
      );
    }
  }
  return problems;
}

const MAX = 500;

/**
 * The review with the code checks applied. When one failed, the verdict is a block, the problems come first in the reasons,
 * and the model's own text follows as far as it fits.
 */
export function applyChecks(review: Review, problems: readonly string[]): Review {
  if (problems.length === 0) return review;
  const head = `Code checks failed: ${problems.join("; ")}.`;
  const note = " Code checks failed.";
  return {
    verdict: "block",
    reasons: `${head} Reviewer: ${review.reasons}`.slice(0, MAX),
    checked: `${review.checked.slice(0, MAX - note.length)}${note}`,
  };
}

/**
 * Makes the checks for one review task: finds the proposal on the board, reads its Deployment, and compares them. When
 * either cannot be done, that is a problem too, so a proposal nobody could check is not passed.
 */
export function proposalChecker(opts: {
  board: Board;
  taskId: string;
  getWorkload: (namespace: string, name: string) => Promise<WorkloadSummary>;
}): () => Promise<string[]> {
  return async () => {
    const tasks = await opts.board.listAllTasks();
    const posts = await opts.board.listAllPosts();
    const proposalTask = proposalTaskOf(tasks.find((task) => task.id === opts.taskId)?.description ?? "");
    const proposal = posts
      .filter((post) => post.taskId === proposalTask && post.author === "remediator")
      .map(proposalFromPost)
      .find((candidate) => candidate !== undefined);
    if (!proposal) return ["the proposal could not be found on the board, so it could not be checked"];

    let workload: WorkloadSummary;
    try {
      workload = await opts.getWorkload(proposal.namespace, proposal.workload);
    } catch (error) {
      return [`the Deployment could not be read, so the proposal could not be checked: ${String(error).slice(0, 200)}`];
    }
    return checkProposal(proposal, workload);
  };
}
