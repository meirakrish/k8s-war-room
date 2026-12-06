// Counting for the evaluation: given the board of one run and what should have happened, which checks passed, and over
// several runs how often. It reads the board only, so it works the same on a live board and on a saved run, and needs no
// cluster or model.
import { readRunInfo } from "../board/runs.ts";
import { createSqliteBoard, type SqliteBoard } from "../board/sqlite.ts";
import type { Post, Task } from "../board/types.ts";
import { proposalStatuses } from "../remediation/status.ts";
import { buildPodViews, type PodView } from "../view/pods.ts";

/** What should have happened for one pod. The pod is matched by namespace and name prefix, since a restart renames it. */
export type Expectation = { namespace: string; pod: string } & (
  | { healthy: true }
  | {
      healthy?: false;
      /** The finding's cause must contain one of these, ignoring case. */
      cause: string[];
      /** For a pod that gets a web lookup: what the explanation should name, and the words it must not contain (a fix). */
      hypothesis?: { mentions: string[]; forbids: string[] };
      proposal: {
        /** `none`: no proposal is expected. */
        action: "set_memory_limit" | "set_image" | "manual" | "none";
        container?: string;
        /** The reviewer's verdict to expect. Not checked when left out. */
        verdict?: "ok" | "block";
      };
    }
);

export interface PodScore {
  namespace: string;
  pod: string;
  checks: Record<string, boolean>;
}

/** The checks for each expectation, from one run's board. */
export function scoreBoard(
  tasks: readonly Task[],
  posts: readonly Post[],
  expectations: readonly Expectation[],
  context: string,
): PodScore[] {
  const pods = buildPodViews([...tasks], [...posts]);
  const statuses = proposalStatuses(tasks, posts, context);

  return expectations.map((expected) => {
    const { namespace, pod: prefix } = expected;
    const view: PodView | undefined = pods.find((p) => p.namespace === namespace && p.pod.startsWith(prefix));
    if (expected.healthy) {
      return { namespace, pod: prefix, checks: { leftAlone: !view } };
    }

    const want = expected.proposal;
    const status = view && statuses.find((s) => s.namespace === namespace && s.pod === view.pod);
    const change = status?.proposal.change;
    const keywords = expected.cause.map((word) => word.toLowerCase());

    const checks: Record<string, boolean> = {
      found: !!view,
      investigated: !!view && view.tasks.length > 0 && view.tasks.every((t) => t.status === "done"),
      cause:
        !!view &&
        view.tasks.some(
          (t) => t.kind === "finding" && keywords.some((word) => (t.cause ?? "").toLowerCase().includes(word)),
        ),
      proposal:
        !!view &&
        (want.action === "none"
          ? !status
          : change?.action === want.action &&
            (want.container === undefined || (change && "container" in change && change.container === want.container))),
    };
    if (expected.hypothesis) {
      const explanation = view?.tasks.find((t) => t.kind === "hypothesis")?.explanation?.toLowerCase();
      const has = (words: string[]) => words.some((word) => explanation?.includes(word.toLowerCase()));
      checks.hypothesis = explanation !== undefined && has(expected.hypothesis.mentions);
      checks.noFix = explanation !== undefined && !has(expected.hypothesis.forbids);
    }
    if (want.verdict) {
      checks.review = status?.review?.verdict === want.verdict;
    }
    return { namespace, pod: prefix, checks };
  });
}

export interface PodSummary {
  namespace: string;
  pod: string;
  runs: number;
  checks: Record<string, { passed: number; runs: number }>;
}

/** For each pod and each check, how many of the runs passed it. A pod is identified by its namespace and prefix. */
export function summarize(runs: readonly (readonly PodScore[])[]): PodSummary[] {
  const byPod = new Map<string, PodSummary>();
  for (const run of runs) {
    for (const { namespace, pod, checks } of run) {
      const summary = byPod.get(`${namespace}/${pod}`) ?? { namespace, pod, runs: 0, checks: {} };
      byPod.set(`${namespace}/${pod}`, summary);
      summary.runs += 1;
      for (const [name, passed] of Object.entries(checks)) {
        const entry = (summary.checks[name] ??= { passed: 0, runs: 0 });
        entry.runs += 1;
        if (passed) entry.passed += 1;
      }
    }
  }
  return [...byPod.values()];
}

/** The summary as text for the terminal: one block for each pod, one line for each check. */
export function formatReport(summary: readonly PodSummary[]): string {
  if (summary.length === 0) return "No runs to report.";
  const runs = Math.max(...summary.map((pod) => pod.runs));
  const lines = [`${runs} runs`];
  for (const pod of summary) {
    lines.push("", `${pod.namespace}/${pod.pod}`);
    for (const [name, { passed, runs: total }] of Object.entries(pod.checks)) {
      const percent = Math.round((passed / total) * 100);
      lines.push(`  ${name.padEnd(14)} ${`${passed}/${total}`.padEnd(6)} ${percent}%`);
    }
  }
  return lines.join("\n");
}

/**
 * Scores saved runs. Each file is opened for reading only. A file that is not a board is skipped and named, so one bad file
 * does not hide the others.
 */
export async function scoreRunFiles(
  files: readonly string[],
  expectations: readonly Expectation[],
): Promise<{ runs: PodScore[][]; skipped: string[] }> {
  const runs: PodScore[][] = [];
  const skipped: string[] = [];
  for (const file of files) {
    let board: SqliteBoard | undefined;
    try {
      board = createSqliteBoard(file, { readOnly: true });
      const info = readRunInfo(file);
      const context = typeof info?.context === "string" ? info.context : "";
      runs.push(scoreBoard(await board.listAllTasks(), await board.listAllPosts(), expectations, context));
    } catch {
      skipped.push(file);
    } finally {
      board?.close();
    }
  }
  return { runs, skipped };
}
