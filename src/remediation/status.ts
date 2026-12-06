// What state a proposal is in, worked out from the posts on the board: waiting for the reviewer, blocked by it, ready for
// the engineer to approve, or approved. The command to run is given only once it is approved. A block cannot be approved
// around: an approval posted for a blocked proposal, or before any review, changes nothing.
import { proposalTaskOf } from "../agents/review.ts";
import type { Post, Task } from "../board/types.ts";
import { commandFor, proposalFromPost, type Proposal } from "./proposal.ts";
import { reviewFromPost, type Review } from "./review.ts";

export type ProposalState = "awaiting_review" | "blocked" | "ready" | "approved" | "manual";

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
  /** The command to run. Only an approved proposal has one. */
  command?: string;
}

const APPROVED = "Approved by the engineer";

/** The post that records the engineer's approval of a proposal. It is posted for the proposal's own task. */
export function approvalToPost(
  proposalTask: string,
  now: Date = new Date(),
): { type: "decision"; text: string; evidence: string } {
  return {
    type: "decision",
    text: APPROVED,
    evidence: `Proposal task ${proposalTask}, approved at ${now.toISOString()}`,
  };
}

/** The approval a post carries: only a decision by the author `engineer`, for a task, that says it is an approval. */
export function approvalFromPost(post: Post): { proposalTask: string } | undefined {
  if (post.type !== "decision" || post.author !== "engineer" || !post.taskId || !post.text.startsWith("Approved")) {
    return undefined;
  }
  return { proposalTask: post.taskId };
}

/** One status for each proposal the remediator has delivered, in the order they came. */
export function proposalStatuses(tasks: readonly Task[], posts: readonly Post[], context: string): ProposalStatus[] {
  const approved = new Set(posts.map((post) => approvalFromPost(post)?.proposalTask));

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
            : approved.has(task.id)
              ? "approved"
              : "ready";
    const command = state === "approved" ? commandFor(proposal, context) : undefined;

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
