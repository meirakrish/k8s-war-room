// A pod's story, in the order it happened: what each agent said, and what is left for the engineer to do. The server writes
// the words and the page only draws them, so this can be tested without a browser.
import type { PodState, PodTaskView, PodView } from "./pods.ts";

export interface TimelineStep {
  who: string;
  /** `yours` is a step that waits for the engineer. */
  state: PodState | "yours";
  what: string;
  detail?: string;
  /** The task the step is for, so the page can add its evidence. Triage and the engineer have none. */
  taskId?: string;
}

/** What the pod needs now: a short label for the list, and a sentence for the card. */
export interface Resolution {
  label: "Run the command" | "Fix by hand" | "Reviewing" | "In progress" | "Stopped";
  tone: "act" | "done" | "manual" | "busy";
  title: string;
  /** What the investigation found, shown on the card with what proves it. */
  cause?: string;
  evidence?: string;
}

export type TimelinePod = PodView & { timeline: TimelineStep[]; resolution: Resolution };

const WHO: Record<string, string> = {
  logs: "Logs",
  events: "Events",
  services: "Services",
  web: "Web lookup",
  remediator: "Remediator",
  reviewer: "Reviewer",
};

const PENDING = {
  waiting: "Waiting for its turn",
  working: "Working on it…",
  stalled: "No result: the agent gave up",
  done: "Done",
};

function resolve(pod: PodView, finished: boolean): Resolution {
  const { proposal } = pod;
  if (proposal?.state === "ready") return { label: "Run the command", tone: "act", title: proposal.summary };
  if (proposal?.state === "blocked") {
    return { label: "Fix by hand", tone: "manual", title: `The reviewer blocked this fix: ${proposal.summary}` };
  }
  if (proposal?.state === "manual") return { label: "Fix by hand", tone: "manual", title: proposal.summary };
  if (!finished) {
    return proposal
      ? { label: "Reviewing", tone: "busy", title: proposal.summary }
      : { label: "In progress", tone: "busy", title: "The agents are still investigating." };
  }
  if (proposal) {
    return { label: "Fix by hand", tone: "manual", title: `The reviewer gave no verdict on: ${proposal.summary}` };
  }
  const cause = pod.tasks.findLast((task) => task.kind === "finding")?.cause;
  return {
    label: "Fix by hand",
    tone: "manual",
    title: cause ? cause.charAt(0).toUpperCase() + cause.slice(1) : "The investigation gave no result.",
  };
}

function taskStep(task: PodTaskView, pod: PodView): TimelineStep {
  const base = { who: WHO[task.agent] ?? task.agent, state: task.status, taskId: task.id };
  switch (task.kind) {
    case "finding":
      return { ...base, what: task.cause ?? "" };
    case "hypothesis":
      return { ...base, what: task.explanation ?? "", detail: "unverified: from a web search" };
    case "proposal":
      return {
        ...base,
        what: pod.proposal?.summary ?? PENDING.done,
        ...(pod.proposal && { detail: pod.proposal.change }),
      };
    case "review":
      return { ...base, what: pod.proposal?.review?.verdict === "block" ? "Blocked the fix" : "Passed the fix" };
    case "pending":
      return { ...base, what: PENDING[task.status] };
  }
}

const YOURS: Partial<Record<Resolution["label"], string>> = {
  "Run the command": "Copy the command and run it yourself.",
  "Fix by hand": "Fix it by hand: there is no command to run.",
};

/** `finished` is true once no agent will run again. Until then a pod with no proposal may still get one. */
export function addTimeline(pod: PodView, options: { finished: boolean; stopped?: boolean }): TimelinePod {
  const found = pod.tasks.findLast((task) => task.kind === "finding");
  const left = pod.tasks.some((task) => task.status === "waiting");
  const cutShort = options.finished && options.stopped === true && left && pod.proposal?.state !== "ready";
  const resolution: Resolution = {
    ...resolve(pod, options.finished),
    // a pod the team did not get through says so, unless what it has already leads somewhere
    ...(cutShort && {
      label: "Stopped" as const,
      tone: "manual" as const,
      title: "The scan was stopped before the agents finished with this pod.",
    }),
    ...(found?.cause && { cause: found.cause }),
    ...(found?.evidence && { evidence: found.evidence }),
  };
  const facts = [
    pod.restarts === undefined ? undefined : `${pod.restarts} restarts`,
    pod.exitCode === undefined ? undefined : `exit code ${pod.exitCode}`,
  ].filter(Boolean);
  const triage: TimelineStep = {
    who: "Triage",
    state: "done",
    what: pod.reason ?? pod.lastReason ?? "unhealthy",
    ...(facts.length > 0 && { detail: facts.join(" · ") }),
  };
  const yours = YOURS[resolution.label];
  return {
    ...pod,
    resolution,
    timeline: [
      triage,
      ...pod.tasks.map((task) => {
        const step = taskStep(task, pod);
        return cutShort && task.status === "waiting" ? { ...step, what: "Not run: the scan was stopped" } : step;
      }),
      ...(yours ? [{ who: "You", state: "yours" as const, what: yours }] : []),
    ],
  };
}
