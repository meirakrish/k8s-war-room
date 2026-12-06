// When the Remediator has posted a proposal, code puts one task for the Reviewer on the board. The Reviewer sees only the
// task text, so it carries what the Remediator was told (the cause and the evidence) and what it proposed.
import { truncateMiddle } from "@meirakrish/llm-kit";
import type { Board } from "../board/types.ts";
import { proposalFromPost, type Proposal } from "../remediation/proposal.ts";
import { remediationTarget } from "./remediation.ts";

const MAX_PART = 500;
const MAX_CONTEXT = 2000;
const PROPOSAL_TASK = /^Proposal task: (\S+)$/m;

/** The proposal task a review task is about, from the line that names it. */
export const proposalTaskOf = (description: string): string | undefined => PROPOSAL_TASK.exec(description)?.[1];

/** What the change sets, in words. The reviewer judges this, so it is not written as a command. */
function describeChange(change: Proposal["change"]): string {
  switch (change.action) {
    case "set_memory_limit":
      return `set_memory_limit on container ${change.container}, memory ${change.memory}`;
    case "set_image":
      return `set_image on container ${change.container}, image ${change.image}`;
    case "manual":
      return "manual";
  }
}

/**
 * For each proposal the Remediator has delivered, puts one task for the reviewer on the board, and never a second for the
 * same proposal. A manual proposal gets none: it has no command to run, so nothing to block. A decision from anyone but the
 * remediator, or one that is not a valid proposal, is not a proposal. Returns the new tasks' ids, in the order they came.
 */
export async function createReviewTasks(board: Board): Promise<string[]> {
  const tasks = await board.listAllTasks();
  const posts = await board.listAllPosts();
  const asked = new Set(
    tasks.filter((task) => task.forAgent === "reviewer").map((task) => proposalTaskOf(task.description)),
  );

  const created: string[] = [];
  for (const task of tasks) {
    if (task.forAgent !== "remediator" || task.status !== "closed" || asked.has(task.id)) {
      continue;
    }

    const proposal = posts
      .filter((post) => post.taskId === task.id && post.author === "remediator")
      .map(proposalFromPost)
      .find((candidate) => candidate !== undefined);
    const target = remediationTarget(task.description);
    // the proposal has to be about what its own task names, so the reviewer reads the Deployment the proposal changes
    if (!proposal || proposal.change.action === "manual") continue;
    if (!target || target.namespace !== proposal.namespace || target.workload !== proposal.workload) continue;

    const description = [
      truncateMiddle(task.description, MAX_CONTEXT),
      `Proposal task: ${task.id}`,
      `Proposal: ${truncateMiddle(proposal.summary, MAX_PART)}`,
      `Why: ${truncateMiddle(proposal.reason, MAX_PART)}`,
      `Risk: ${truncateMiddle(proposal.risk, MAX_PART)}`,
      `Change: ${describeChange(proposal.change)}`,
    ].join("\n");
    created.push(await board.addTask("review", description, "reviewer"));
  }
  return created;
}
