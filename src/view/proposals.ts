// What the page draws for a proposal. The server writes the words, and the page only draws them, as text. The command is
// in the view only for a proposal the reviewer passed, so a page that draws whatever it is given never shows a blocked one.
import type { Proposal } from "../remediation/proposal.ts";
import type { Review } from "../remediation/review.ts";
import type { ProposalState, ProposalStatus } from "../remediation/status.ts";
import type { PodView } from "./pods.ts";

export interface ProposalView {
  /** The id of the proposal's task. The page uses it to remember what is open. */
  id: string;
  state: ProposalState;
  summary: string;
  reason: string;
  risk: string;
  /** The change in words. */
  change: string;
  /** The reviewer's verdict, once there is one. */
  review?: Review;
  /** What to do next, or why there is no command. */
  note: string;
  /** The command to run. Only one the reviewer passed has one. */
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
  blocked: "Blocked by the reviewer: there is no command.",
  ready: "The reviewer passed it. Copy the command and run it yourself: nothing here runs it.",
  manual: "Manual: there is nothing to run.",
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
    note: NOTES[state],
    ...(state === "ready" && status.command && { command: status.command }),
  };
}

/** Gives each pod the view of the proposal that is about it, matched on namespace and pod name together. */
export function attachProposals(pods: readonly PodView[], statuses: readonly ProposalStatus[]): PodView[] {
  return pods.map((pod) => {
    const status = statuses.find((candidate) => candidate.namespace === pod.namespace && candidate.pod === pod.pod);
    return status ? { ...pod, proposal: proposalView(status) } : pod;
  });
}
