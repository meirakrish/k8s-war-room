// What the page draws for a proposal. The server writes the words and decides what may be clicked, and the page only draws
// them, as text. The command is in the view only for an approved proposal, so a page that draws whatever it is given can
// never show a command early.
import type { Proposal } from "../remediation/proposal.ts";
import type { Review } from "../remediation/review.ts";
import type { ProposalState, ProposalStatus } from "../remediation/status.ts";
import type { PodView } from "./pods.ts";

export interface ProposalView {
  /** The id of the proposal's task. The page sends it to approve. */
  id: string;
  state: ProposalState;
  summary: string;
  reason: string;
  risk: string;
  /** The change in words. */
  change: string;
  /** The reviewer's verdict, once there is one. */
  review?: Review;
  /** True only for a proposal the reviewer passed and the engineer has not approved yet. */
  canApprove: boolean;
  /** Why it cannot be approved, or what to do next. */
  note: string;
  /** The command to run. Only an approved proposal has one. */
  command?: string;
}

function describeChange(change: Proposal["change"]): string {
  switch (change.action) {
    case "set_memory_limit":
      return `Set the memory limit of container ${change.container} to ${change.memory}`;
    case "set_image":
      return `Set the image of container ${change.container} to ${change.image}`;
    case "manual":
      return "Manual: a person has to decide, nothing is run";
  }
}

const NOTES: Record<ProposalState, string> = {
  awaiting_review: "Waiting for the reviewer.",
  blocked: "Blocked by the reviewer: it cannot be approved.",
  ready: "The reviewer passed it. Approve it to see the command.",
  approved: "Approved. Copy the command and run it yourself: nothing here runs it.",
  manual: "Manual: there is nothing to run, so there is nothing to approve.",
};

export function proposalView(status: ProposalStatus): ProposalView {
  const { proposal, state } = status;
  return {
    id: status.id,
    state,
    summary: proposal.summary,
    reason: proposal.reason,
    risk: proposal.risk,
    change: describeChange(proposal.change),
    ...(status.review && { review: status.review }),
    canApprove: state === "ready",
    note: NOTES[state],
    ...(state === "approved" && status.command && { command: status.command }),
  };
}

/** Gives each pod the view of the proposal that is about it, matched on namespace and pod name together. */
export function attachProposals(pods: readonly PodView[], statuses: readonly ProposalStatus[]): PodView[] {
  return pods.map((pod) => {
    const status = statuses.find((candidate) => candidate.namespace === pod.namespace && candidate.pod === pod.pod);
    return status ? { ...pod, proposal: proposalView(status) } : pod;
  });
}

/**
 * For a saved run, shown again: a proposal that was ready to approve cannot be approved, since the board is read-only, and
 * the note says why. An approved proposal keeps its command, and the others are left as they are.
 */
export function lockProposals(pods: readonly PodView[]): PodView[] {
  return pods.map((pod) =>
    pod.proposal?.canApprove
      ? {
          ...pod,
          proposal: {
            ...pod.proposal,
            canApprove: false,
            note: "This is a saved run: it is read-only, so it cannot be approved.",
          },
        }
      : pod,
  );
}
