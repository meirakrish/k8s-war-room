import { describe, expect, it } from "vitest";
import type { PodView } from "../src/view/pods.ts";
import { commandFor, type Proposal } from "../src/remediation/proposal.ts";
import type { ProposalState, ProposalStatus } from "../src/remediation/status.ts";
import { attachProposals, proposalView } from "../src/view/proposals.ts";

// What the page draws for a proposal. The server writes the words and decides what may be clicked, and the page only draws
// them, as text. The command is in the view only for an approved proposal, so a page that draws whatever it is given can
// never show a command early.
const memory: Proposal = {
  namespace: "shop",
  workload: "recommender",
  summary: "Raise the memory limit of recommender from 64Mi to 256Mi",
  reason: "The container was killed at its 64Mi memory limit.",
  risk: "Uses more memory on the node.",
  change: { action: "set_memory_limit", container: "app", memory: "256Mi" },
};
const image: Proposal = {
  ...memory,
  workload: "payments",
  change: { action: "set_image", container: "app", image: "nginx:1.27-alpine" },
};
const manual: Proposal = { ...memory, change: { action: "manual" } };
const ok = {
  verdict: "ok",
  reasons: "The container exists and the new limit is higher.",
  checked: "get_workload showed app at 64Mi.",
} as const;
const block = {
  verdict: "block",
  reasons: "The proposal names a container the Deployment does not have.",
  checked: "get_workload showed only app.",
} as const;

const status = (
  state: ProposalState,
  proposal: Proposal = memory,
  extra: Partial<ProposalStatus> = {},
): ProposalStatus => ({
  id: "t-1",
  namespace: proposal.namespace,
  pod: "recommender-5c5b6ccfbc-9h2j9",
  workload: proposal.workload,
  proposal,
  state,
  ...extra,
});

describe("proposalView", () => {
  it("carries the id the page sends to approve, and the state", () => {
    expect(proposalView(status("ready", memory, { review: ok }))).toMatchObject({ id: "t-1", state: "ready" });
  });

  it("carries the summary, the reason and the risk as they are", () => {
    expect(proposalView(status("awaiting_review"))).toMatchObject({
      summary: memory.summary,
      reason: memory.reason,
      risk: memory.risk,
    });
  });

  it.each([
    [memory, "Set the memory limit of container app to 256Mi"],
    [image, "Set the image of container app to nginx:1.27-alpine"],
    [manual, "Manual: a person has to decide, nothing is run"],
  ])("says the change in words", (proposal, words) => {
    expect(proposalView(status("awaiting_review", proposal)).change).toBe(words);
  });

  it("carries the reviewer's verdict, its reasons and what it checked, once there is one", () => {
    expect(proposalView(status("blocked", memory, { review: block })).review).toEqual(block);
    expect(proposalView(status("ready", memory, { review: ok })).review).toEqual(ok);
  });

  it("has no review before the reviewer has given a verdict", () => {
    expect(proposalView(status("awaiting_review"))).not.toHaveProperty("review");
  });

  it("can be approved only when it is ready", () => {
    const can = (state: ProposalState, review?: typeof ok | typeof block) =>
      proposalView(status(state, state === "manual" ? manual : memory, review ? { review } : {})).canApprove;

    expect(can("ready", ok)).toBe(true);
    expect(can("awaiting_review")).toBe(false);
    expect(can("blocked", block)).toBe(false);
    expect(can("approved", ok)).toBe(false);
    expect(can("manual")).toBe(false);
  });

  it("gives the command only for an approved proposal", () => {
    const command = commandFor(memory, "minikube")!;

    expect(proposalView(status("approved", memory, { review: ok, command })).command).toBe(command);
    for (const state of ["awaiting_review", "blocked", "ready", "manual"] as const) {
      expect(proposalView(status(state, state === "manual" ? manual : memory, { command })).command).toBeUndefined();
    }
  });

  it("says why a proposal cannot be approved, and what the engineer does once it is", () => {
    const note = (state: ProposalState, proposal = memory) => proposalView(status(state, proposal)).note;

    expect(note("awaiting_review")).toMatch(/reviewer/i);
    expect(note("blocked")).toMatch(/blocked/i);
    expect(note("manual", manual)).toMatch(/manual|nothing to run/i);
    expect(note("ready")).toMatch(/approve/i);
    expect(note("approved")).toMatch(/run|copy/i);
  });

  it("leaves text as it is: the page draws it as text, so nothing is escaped or changed", () => {
    const view = proposalView(
      status(
        "blocked",
        { ...memory, summary: "<img src=x onerror=alert(1)> raise it" },
        { review: { ...block, reasons: "<b>no</b> such container" } },
      ),
    );

    expect(view.summary).toBe("<img src=x onerror=alert(1)> raise it");
    expect(view.review?.reasons).toBe("<b>no</b> such container");
  });

  it("does not change what it is given", () => {
    const input = status("approved", memory, { review: ok, command: commandFor(memory, "minikube")! });
    const copy = structuredClone(input);
    proposalView(input);
    expect(input).toEqual(copy);
  });
});

const pod = (namespace: string, name: string): PodView => ({
  namespace,
  pod: name,
  state: "done",
  steps: [{ label: "Triage", status: "done" }],
  tasks: [],
});

describe("attachProposals", () => {
  const pods = [
    pod("shop", "recommender-5c5b6ccfbc-9h2j9"),
    pod("shop", "frontend-7bb584f994-dfrmm"),
    pod("billing", "recommender-5c5b6ccfbc-9h2j9"),
  ];

  it("gives a pod the view of the proposal that is about it", () => {
    const attached = attachProposals(pods, [status("ready", memory, { review: ok })]);

    expect(attached[0]!.proposal).toMatchObject({ id: "t-1", state: "ready", summary: memory.summary });
  });

  it("leaves a pod with no proposal without a `proposal` field", () => {
    const attached = attachProposals(pods, [status("ready", memory, { review: ok })]);

    expect(attached[1]).not.toHaveProperty("proposal");
  });

  it("matches the namespace as well as the pod name, since two namespaces can hold a pod of the same name", () => {
    const attached = attachProposals(pods, [status("ready", memory, { review: ok })]);

    expect(attached[0]!.proposal).toBeDefined();
    expect(attached[2]).not.toHaveProperty("proposal");
  });

  it("ignores a proposal whose pod has no card, instead of failing", () => {
    const lonely = status("ready", memory, { review: ok });
    expect(attachProposals([pod("shop", "other-5d4c8b7f9-zzzzz")], [lonely])[0]).not.toHaveProperty("proposal");
  });

  it("gives each pod its own proposal when several have one", () => {
    const attached = attachProposals(pods, [
      status("ready", memory, { review: ok, id: "t-1" }),
      status("blocked", image, { review: block, id: "t-2", namespace: "billing", pod: "recommender-5c5b6ccfbc-9h2j9" }),
    ]);

    expect(attached.map((p) => p.proposal?.id)).toEqual(["t-1", undefined, "t-2"]);
  });

  it("keeps the pods, their order and everything else about them", () => {
    const attached = attachProposals(pods, [status("ready", memory, { review: ok })]);

    expect(attached.map((p) => [p.namespace, p.pod])).toEqual(pods.map((p) => [p.namespace, p.pod]));
    expect(attached[1]).toEqual(pods[1]);
  });

  it("does not change what it is given", () => {
    const copy = structuredClone(pods);
    attachProposals(pods, [status("ready", memory, { review: ok })]);
    expect(pods).toEqual(copy);
  });

  it("gives the pods back as they were when there are no proposals", () => {
    expect(attachProposals(pods, [])).toEqual(pods);
  });
});
