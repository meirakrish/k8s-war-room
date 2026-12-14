import { describe, expect, it } from "vitest";
import type { PodTaskView, PodView } from "../src/view/pods.ts";
import type { ProposalView } from "../src/view/proposals.ts";
import { addTimeline } from "../src/view/timeline.ts";

const logs: PodTaskView = { id: "t1", agent: "logs", status: "done", kind: "finding", cause: "out of memory" };
const pod = (changes: Partial<PodView> = {}): PodView => ({
  namespace: "shop",
  pod: "recommender-1",
  reason: "OOMKilled",
  restarts: 3,
  exitCode: 137,
  state: "done",
  steps: [],
  tasks: [logs],
  ...changes,
});
const proposal = (state: ProposalView["state"]): ProposalView => ({
  id: "t2",
  state,
  summary: "Raise the limit",
  reason: "r",
  risk: "k",
  change: "Set the memory limit",
  note: "n",
});
const view = (changes: Partial<PodView> = {}, finished = true) => addTimeline(pod(changes), { finished });
const who = (changes?: Partial<PodView>, finished?: boolean) => view(changes, finished).timeline.map((s) => s.who);

describe("addTimeline: the steps", () => {
  it("starts with Triage, done, naming the pod's reason and its facts", () => {
    expect(view().timeline[0]).toMatchObject({
      who: "Triage",
      state: "done",
      what: "OOMKilled",
      detail: "3 restarts · exit code 137",
    });
  });

  it("gives a finding's cause", () => {
    expect(view().timeline[1]).toMatchObject({ who: "Logs", what: "out of memory", taskId: "t1" });
  });

  it("names each agent's step", () => {
    const agents = ["logs", "web", "remediator", "reviewer"];
    const tasks: PodTaskView[] = agents.map((agent) => ({ id: agent, agent, status: "waiting", kind: "pending" }));
    expect(who({ tasks }, false)).toEqual(["Triage", "Logs", "Web lookup", "Remediator", "Reviewer"]);
  });

  it("says that a task is waiting or working", () => {
    for (const status of ["waiting", "working", "stalled"] as const) {
      const step = view({ tasks: [{ id: "t1", agent: "logs", status, kind: "pending" }] }, false).timeline[1];
      expect(step?.state).toBe(status);
      expect(step?.what).toBeTruthy();
    }
  });

  it("marks a web hypothesis as unverified", () => {
    const web: PodTaskView = { id: "t3", agent: "web", status: "done", kind: "hypothesis", explanation: "maybe" };
    expect(view({ tasks: [web] }).timeline[1]).toMatchObject({
      what: "maybe",
      detail: expect.stringMatching(/unverified/),
    });
  });

  it("ends with the engineer's step when a proposal is ready", () => {
    expect(view({ proposal: proposal("ready") }).timeline.at(-1)).toMatchObject({ who: "You", state: "yours" });
  });

  it("has no step for the engineer while the pod is still being investigated", () => {
    expect(who({}, false)).not.toContain("You");
    expect(who({ proposal: proposal("awaiting_review"), state: "waiting" }, false)).not.toContain("You");
  });
});

describe("addTimeline: the resolution", () => {
  const label = (changes?: Partial<PodView>, finished?: boolean) => view(changes, finished).resolution.label;

  it("asks for the command to be run", () => {
    expect(label({ proposal: proposal("ready") })).toBe("Run the command");
    expect(view({ proposal: proposal("ready") }).resolution.title).toBe("Raise the limit");
  });

  it("says to fix by hand when there is no command to approve", () => {
    for (const state of ["blocked", "manual", "awaiting_review"] as const) {
      expect(label({ proposal: proposal(state) })).toBe("Fix by hand");
    }
    expect(label()).toBe("Fix by hand");
    expect(view().resolution.title).toBe("Out of memory");
  });

  it("says the investigation gave no result, when it gave none", () => {
    const stalled: PodTaskView = { id: "t1", agent: "logs", status: "stalled", kind: "pending" };
    expect(view({ tasks: [stalled], state: "stalled" }).resolution.title).toMatch(/no result/);
  });

  it("decides nothing before the run has finished, since a proposal may still be coming", () => {
    expect(label({}, false)).toBe("In progress");
    expect(label({ proposal: proposal("awaiting_review"), state: "working" }, false)).toBe("Reviewing");
  });
});

describe("addTimeline: what the card shows under its title", () => {
  it("gives the finding's cause and evidence, also when the title is a proposed fix", () => {
    const tasks: PodTaskView[] = [{ ...logs, evidence: "exit code 137" }];
    expect(view({ tasks, proposal: proposal("ready") }).resolution).toMatchObject({
      title: "Raise the limit",
      cause: "out of memory",
      evidence: "exit code 137",
    });
  });

  it("has neither when there is no finding", () => {
    const { resolution } = view({ tasks: [] });
    expect(resolution.cause).toBeUndefined();
    expect(resolution.evidence).toBeUndefined();
  });
});

describe("addTimeline: a scan that was stopped", () => {
  const waiting: PodTaskView = { id: "t2", agent: "web", status: "waiting", kind: "pending" };

  it("says so for a pod with a task that never ran", () => {
    const stopped = addTimeline(pod({ tasks: [logs, waiting], state: "waiting" }), { finished: true, stopped: true });

    expect(stopped.resolution.label).toBe("Stopped");
    expect(stopped.timeline.map((step) => step.what)).toContain("Not run: the scan was stopped");
  });

  it("leaves a pod the team got through as it is", () => {
    expect(addTimeline(pod(), { finished: true, stopped: true }).resolution.label).toBe("Fix by hand");
  });
});
