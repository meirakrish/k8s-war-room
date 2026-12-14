// What the page draws for each pod. The board holds tasks and posts as text, and the page shows one card for each pod,
// so this groups them, reads the facts out of the text, and gives the page plain fields. The page only draws them, as
// text, so this can be tested without a browser.
import type { Post, Task, TaskStatus } from "../board/types.ts";
import type { ProposalView } from "./proposals.ts";

/**
 * `stalled` is a task an agent claimed and then gave up on: the board says inProgress, but nobody is working on it, and
 * it has no result.
 */
export type PodState = "waiting" | "working" | "stalled" | "done";

export interface PodTaskView {
  id: string;
  /** The agent the task is for: logs, events or web. */
  agent: string;
  status: PodState;
  /** `pending` until the task is done and has something to read. */
  /**
   * `proposal` and `review` are a delivered proposal and a delivered verdict. They have no panel of their own: the pod's
   * proposal is drawn for them. `pending` is a task with nothing to read yet, or none left behind.
   */
  kind: "finding" | "hypothesis" | "proposal" | "review" | "pending";
  // a finding
  cause?: string;
  notVisible?: string;
  evidence?: string;
  // a hypothesis
  explanation?: string;
  notVerified?: string;
  /** The links of the search results the hypothesis rests on. Empty when the search found nothing. */
  links?: string[];
}

export interface PodView {
  namespace: string;
  pod: string;
  /** What the pod belongs to, for example a Deployment. Left out when its task does not say. */
  owner?: { kind: string; name: string };
  /** What the pod shows now, for example CrashLoopBackOff. Left out when its task does not say. */
  reason?: string;
  /** Why its last run ended, for example OOMKilled. */
  lastReason?: string;
  exitCode?: number;
  restarts?: number;
  /** Set when this is not a pod but a Service no pod is behind: the labels it selects. `pod` is then `service/<name>`. */
  selector?: string;
  state: PodState;
  /** Triage, which is always done, then one step for each task. */
  steps: { label: string; status: PodState }[];
  tasks: PodTaskView[];
  /** The Remediator's proposal for this pod and where it stands. Left out when there is none. */
  proposal?: ProposalView;
}

// Triage writes "Namespace: shop, Pod: <name>, phase: ..." and a lookup task starts the same way. Neither a namespace
// nor a pod name has a comma or a space.
const NAMESPACE = /Namespace: ([^,\s]+)/;
const POD = /Pod: ([^,\s]+)/;
const SERVICE = /Service: ([^,\s]+)/;

/**
 * A task the board calls inProgress is being worked on only if the run names it as running. Any other one was given up on.
 */
const stateOfTask = (task: Task, runningTaskIds: readonly string[]): PodState =>
  task.status === "closed"
    ? "done"
    : task.status === "open"
      ? "waiting"
      : runningTaskIds.includes(task.id)
        ? "working"
        : "stalled";

/** The owner Triage wrote, as `owner: Deployment/recommender`. */
function ownerFrom(text: string): { kind: string; name: string } | undefined {
  const match = /, owner: ([A-Za-z]+)\/([^,\s]+)/.exec(text);
  return match?.[1] && match[2] ? { kind: match[1], name: match[2] } : undefined;
}

const capture = (pattern: RegExp, text: string): string | undefined => pattern.exec(text)?.[1]?.trim();
const number = (text: string | undefined): number | undefined => (text === undefined ? undefined : Number(text));

/** The pod a task is about, from the first line of its description. A task that names none stands alone. */
function podOf(task: Task): { namespace: string; pod: string; key: string } {
  const head = task.description.split("\n")[0] ?? "";
  const namespace = capture(NAMESPACE, head);
  const service = capture(SERVICE, head);
  const pod = capture(POD, head) ?? (service && `service/${service}`);
  return namespace && pod
    ? { namespace, pod, key: `${namespace}/${pod}` }
    : { namespace: "unknown", pod: `task ${task.id}`, key: `task:${task.id}` };
}

/** Splits "<first label>: ...\n<second label>: ..." into its two parts. Unlabelled text is all the first part. */
function twoParts(text: string, first: string, second: string): [string, string] {
  const match = new RegExp(`^${first}: ([\\s\\S]*?)\\n${second}: ([\\s\\S]*)$`).exec(text);
  return match ? [match[1] ?? "", match[2] ?? ""] : [text, ""];
}

function taskView(task: Task, posts: readonly Post[], runningTaskIds: readonly string[]): PodTaskView {
  const status = stateOfTask(task, runningTaskIds);
  const base = { id: task.id, agent: task.forAgent, status };
  if (status !== "done") {
    return { ...base, kind: "pending" };
  }

  // the remediator's and the reviewer's results are decisions. The engineer's approval is a decision on the remediator's task
  // too, so any decision on one of their tasks means it delivered.
  if (
    (task.forAgent === "remediator" || task.forAgent === "reviewer") &&
    posts.some((p) => p.taskId === task.id && p.type === "decision")
  ) {
    return { ...base, kind: task.forAgent === "remediator" ? "proposal" : "review" };
  }

  const result = posts.findLast((p) => p.taskId === task.id && (p.type === "finding" || p.type === "hypothesis"));
  if (result?.type === "finding") {
    const [cause, notVisible] = twoParts(result.text, "Cause", "Not visible");
    return { ...base, kind: "finding", cause, notVisible, evidence: result.evidence };
  }
  if (result?.type === "hypothesis") {
    const [explanation, notVerified] = twoParts(result.text, "Explanation", "Not verified");
    const links = result.evidence.split(", ").filter((part) => /^https?:\/\//.test(part));
    return { ...base, kind: "hypothesis", explanation, notVerified, links };
  }
  return { ...base, kind: "pending" };
}

function stateOf(tasks: readonly PodTaskView[]): PodState {
  if (tasks.some((t) => t.status === "working")) return "working";
  if (tasks.some((t) => t.status === "stalled")) return "stalled";
  if (tasks.some((t) => t.status === "waiting")) return "waiting";
  return "done";
}

/**
 * One view for each pod, in the order the pods first appear on the board. A pod is its namespace and its name
 * together. Its facts come from the task Triage wrote, not from a lookup task, which says only where the pod is.
 */
export function buildPodViews(
  tasks: readonly Task[],
  posts: readonly Post[],
  options: { runningTaskIds?: readonly string[] | undefined } = {},
): PodView[] {
  const groups = new Map<string, { namespace: string; pod: string; tasks: Task[] }>();
  for (const task of tasks) {
    const { namespace, pod, key } = podOf(task);
    const group = groups.get(key) ?? { namespace, pod, tasks: [] };
    group.tasks.push(task);
    groups.set(key, group);
  }

  return [...groups.values()].map(({ namespace, pod, tasks: own }) => {
    // the pod's facts are in the task Triage wrote, not in a lookup, a remediation or a review task
    const source = (own.find((t) => ["logs", "events", "services"].includes(t.forAgent)) ?? own[0])!.description;
    const views = own.map((task) => taskView(task, posts, options.runningTaskIds ?? []));
    const state = stateOf(views);

    return {
      namespace,
      pod,
      ...optional({
        reason: capture(/, reason: ([^,]+)/, source),
        lastReason: capture(/last reason: ([^,]+)/, source),
        exitCode: number(capture(/last exit code: (\d+)/, source) ?? capture(/(?:^|, )exit code: (\d+)/, source)),
        restarts: number(capture(/restart count: (\d+)/, source)),
        owner: ownerFrom(source),
        selector: capture(/, selector: (.+)$/m, source),
      }),
      state,
      steps: [
        { label: "Triage", status: "done" as const },
        ...views.map((t) => ({ label: t.agent, status: t.status })),
      ],
      tasks: views,
    };
  });
}

/** Drops the fields that are undefined, so a fact the task does not state is absent, not present and empty. */
function optional<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}

export interface ScopeSummary {
  /** `all`, or the namespace's name. */
  key: string;
  label: string;
  pods: number;
  /** Pods that are not done. */
  open: number;
  tasks: number;
  tasksDone: number;
  /** Tasks for the web agent, finished or not. */
  lookups: number;
  restarts: number;
  /** For the filter buttons: how many of the scope's pods are in each state. */
  counts: { all: number; waiting: number; working: number; stalled: number; done: number };
  /** What the sidebar says: `no issues`, `N open` or `all done`. */
  badge: string;
  tone: "ok" | "bad";
}

function summarizeScope(key: string, label: string, pods: readonly PodView[]): ScopeSummary {
  const tasks = pods.flatMap((pod) => pod.tasks);
  const count = (state: PodState) => pods.filter((pod) => pod.state === state).length;
  const open = pods.filter((pod) => pod.state !== "done").length;

  return {
    key,
    label,
    pods: pods.length,
    open,
    tasks: tasks.length,
    tasksDone: tasks.filter((task) => task.status === "done").length,
    lookups: tasks.filter((task) => task.agent === "web").length,
    restarts: pods.reduce((sum, pod) => sum + (pod.restarts ?? 0), 0),
    counts: {
      all: pods.length,
      waiting: count("waiting"),
      working: count("working"),
      stalled: count("stalled"),
      done: count("done"),
    },
    badge: pods.length === 0 ? "no issues" : open > 0 ? `${open} open` : "all done",
    tone: open > 0 ? "bad" : "ok",
  };
}

/**
 * The scopes the page can show: all namespaces first, then one for each namespace the scan went through, in that order,
 * even when it has no pods. A namespace that only the pods name is added after them.
 */
export function summarizeScopes(pods: readonly PodView[], namespaces: readonly string[]): ScopeSummary[] {
  const names = [...new Set([...namespaces, ...pods.map((pod) => pod.namespace)])];
  return [
    summarizeScope("all", "All namespaces", pods),
    ...names.map((name) =>
      summarizeScope(
        name,
        name,
        pods.filter((pod) => pod.namespace === name),
      ),
    ),
  ];
}
