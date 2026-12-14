// What state a proposal is in, worked out from the posts on the board: waiting for the reviewer, blocked by it, ready to
// run, or manual. The command is given only for one the reviewer passed. Nothing here runs it: the engineer does.
import { proposalTaskOf } from "../agents/review.ts";
import type { Post, Task } from "../board/types.ts";
import { commandFor, proposalFromPost, type Proposal } from "./proposal.ts";
import { reviewFromPost, type Review } from "./review.ts";

export type ProposalState = "awaiting_review" | "blocked" | "ready" | "manual";

export interface ProposalStatus {
  /** The id of the remediator's task that delivered the proposal. It names the proposal everywhere else. */
  id: string;
  namespace: string;
  pod: string;
  workload: string;
  proposal: Proposal;
  /** The reviewer's verdict, once there is one. */
  review?: Review;
  state: ProposalState;
  /** The command to run. Only one the reviewer passed has one. */
  command?: string;
}

/** One status for each proposal the remediator has delivered, in the order they came. */
export function proposalStatuses(tasks: readonly Task[], posts: readonly Post[], context: string): ProposalStatus[] {
  const statuses: ProposalStatus[] = [];
  for (const task of tasks) {
    if (task.forAgent !== "remediator" || task.status !== "closed") {
      continue;
    }
    const proposal = posts
      .filter((post) => post.taskId === task.id && post.author === "remediator")
      .map(proposalFromPost)
      .find((candidate) => candidate !== undefined);
    if (!proposal) {
      continue;
    }

    // the reviewer's task for this proposal names it, and the verdict is the reviewer's post on that task
    const review = tasks
      .filter((candidate) => candidate.forAgent === "reviewer" && proposalTaskOf(candidate.description) === task.id)
      .flatMap((reviewTask) => posts.filter((post) => post.taskId === reviewTask.id).map(reviewFromPost))
      .find((verdict) => verdict !== undefined);

    const state: ProposalState =
      proposal.change.action === "manual"
        ? "manual"
        : !review
          ? "awaiting_review"
          : review.verdict === "block"
            ? "blocked"
            : "ready";
    const command = state === "ready" ? commandFor(proposal, context) : undefined;

    statuses.push({
      id: task.id,
      namespace: proposal.namespace,
      pod: /Pod: ([^,\s]+)/.exec(task.description.split("\n")[0] ?? "")?.[1] ?? "unknown",
      workload: proposal.workload,
      proposal,
      ...(review && { review }),
      state,
      ...(command && { command }),
    });
  }
  return statuses;
}
