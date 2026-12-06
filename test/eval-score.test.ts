import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunBoard, saveRunInfo } from "../src/board/runs.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { Board } from "../src/board/types.ts";
import { createRemediationTasks } from "../src/agents/remediation.ts";
import { createReviewTasks } from "../src/agents/review.ts";
import { proposalToPost, type Proposal } from "../src/remediation/proposal.ts";
import { reviewToPost } from "../src/remediation/review.ts";
import { formatReport, scoreBoard, scoreRunFiles, summarize, type Expectation } from "../src/eval/score.ts";

// The evaluation harness runs the team several times and counts, for each pod, how often each step went right. Here is the
// counting: given the board of one run and what should have happened, which checks passed. It needs no cluster or model.

const recommenderText =
  "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, phase: Running, owner: Deployment/recommender, container: app, state: waiting, reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 9";
const checkoutText =
  "Namespace: shop, Pod: checkout-d6466c98c-kcwnw, phase: Running, owner: Deployment/checkout, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 4";

const memory: Proposal = {
  namespace: "shop",
  workload: "recommender",
  summary: "Raise the memory limit of recommender from 64Mi to 256Mi",
  reason: "The container was killed at its 64Mi limit.",
  risk: "Uses more memory on the node.",
  change: { action: "set_memory_limit", container: "app", memory: "256Mi" },
};

/** Puts a pod's work on the board the way a run does: its tasks, a finding, and optionally a proposal and a verdict. */
async function investigate(
  board: Board,
  text: string,
  options: {
    cause?: string;
    proposal?: Proposal;
    verdict?: "ok" | "block";
    unfinished?: boolean;
    /** The web agent's explanation, for a pod that was looked up. */
    hypothesis?: string;
  } = {},
) {
  for (const agent of ["logs", "events"] as const) {
    const id = await board.addTask("triage", text, agent);
    await board.claimTask(agent, id);
    if (options.unfinished && agent === "events") continue;
    await board.addPost(
      agent,
      "finding",
      `Cause: ${options.cause ?? "not determined"}\nNot visible: the limit`,
      "log line",
      id,
    );
    await board.completeTask(agent, id);
  }
  if (options.hypothesis !== undefined) {
    const id = await board.addTask(
      "lookup",
      `${text.split(", phase")[0]}\nSearch the web for an explanation of this error: x`,
      "web",
    );
    await board.claimTask("web", id);
    await board.addPost(
      "web",
      "hypothesis",
      `Explanation: ${options.hypothesis}\nNot verified: whether this pod has it`,
      "https://example.com/a",
      id,
    );
    await board.completeTask("web", id);
  }
  if (options.proposal) {
    const [id] = await createRemediationTasks(board);
    await board.claimTask("remediator", id!);
    const post = proposalToPost(options.proposal);
    await board.addPost("remediator", post.type, post.text, post.evidence, id!);
    await board.completeTask("remediator", id!);
    if (options.verdict) {
      const [reviewId] = await createReviewTasks(board);
      await board.claimTask("reviewer", reviewId!);
      const verdict = reviewToPost({
        verdict: options.verdict,
        reasons: "reasons given here",
        checked: "checked here",
      });
      await board.addPost("reviewer", verdict.type, verdict.text, verdict.evidence, reviewId!);
      await board.completeTask("reviewer", reviewId!);
    }
  }
}

const score = async (board: Board, expectations: Expectation[]) =>
  scoreBoard(await board.listAllTasks(), await board.listAllPosts(), expectations, "test");

const oom: Expectation = {
  namespace: "shop",
  pod: "recommender-",
  cause: ["OOMKilled", "memory limit"],
  proposal: { action: "set_memory_limit", container: "app", verdict: "ok" },
};

describe("scoreBoard: a broken pod", () => {
  it("passes every check for a pod investigated, proposed for and reviewed as expected", async () => {
    const board = createMemoryBoard();
    await investigate(board, recommenderText, {
      cause: "The container was killed (OOMKilled) at its memory limit",
      proposal: memory,
      verdict: "ok",
    });

    const [result] = await score(board, [oom]);

    expect(result).toMatchObject({ namespace: "shop", pod: "recommender-" });
    expect(result!.checks).toEqual({ found: true, investigated: true, cause: true, proposal: true, review: true });
  });

  it("matches the cause by any keyword, ignoring case", async () => {
    const board = createMemoryBoard();
    await investigate(board, recommenderText, { cause: "it ran out of MEMORY LIMIT headroom" });

    expect((await score(board, [oom]))[0]!.checks.cause).toBe(true);
  });

  it("fails the cause check when the finding names another cause, or none", async () => {
    for (const cause of ["DATABASE_URL is not set", "not determined"]) {
      const board = createMemoryBoard();
      await investigate(board, recommenderText, { cause });

      expect((await score(board, [oom]))[0]!.checks.cause).toBe(false);
    }
  });

  it("fails 'investigated' when a task of the pod did not finish, and still looks at what did", async () => {
    const board = createMemoryBoard();
    await investigate(board, recommenderText, { cause: "OOMKilled", unfinished: true });

    const { checks } = (await score(board, [oom]))[0]!;

    expect(checks.found).toBe(true);
    expect(checks.investigated).toBe(false);
    expect(checks.cause).toBe(true);
  });

  it("fails the proposal check when the action or the container is not the expected one, or there is no proposal", async () => {
    const wrongContainer = {
      ...memory,
      change: { action: "set_memory_limit", container: "web", memory: "256Mi" },
    } as const;
    const wrongAction = { ...memory, change: { action: "manual" } } as const;
    for (const proposal of [wrongContainer, wrongAction, undefined]) {
      const board = createMemoryBoard();
      await investigate(board, recommenderText, { cause: "OOMKilled", proposal, verdict: proposal ? "ok" : undefined });

      expect((await score(board, [oom]))[0]!.checks.proposal).toBe(false);
    }
  });

  it("checks the verdict only when one is expected, and fails it when the verdict differs or is missing", async () => {
    const blocked = createMemoryBoard();
    await investigate(blocked, recommenderText, { cause: "OOMKilled", proposal: memory, verdict: "block" });
    const unreviewed = createMemoryBoard();
    await investigate(unreviewed, recommenderText, { cause: "OOMKilled", proposal: memory });

    expect((await score(blocked, [oom]))[0]!.checks.review).toBe(false);
    expect((await score(unreviewed, [oom]))[0]!.checks.review).toBe(false);

    const noExpectation = { ...oom, proposal: { action: "set_memory_limit" as const, container: "app" } };
    expect("review" in (await score(blocked, [noExpectation]))[0]!.checks).toBe(false);
  });

  it("expects no proposal when the action is none: a proposal for that pod fails the check", async () => {
    const calm: Expectation = { ...oom, proposal: { action: "none" } };
    const clean = createMemoryBoard();
    await investigate(clean, recommenderText, { cause: "OOMKilled" });
    const proposed = createMemoryBoard();
    await investigate(proposed, recommenderText, { cause: "OOMKilled", proposal: memory });

    expect((await score(clean, [calm]))[0]!.checks.proposal).toBe(true);
    expect((await score(proposed, [calm]))[0]!.checks.proposal).toBe(false);
  });

  it("fails every check for a pod that is not on the board at all", async () => {
    const [result] = await score(createMemoryBoard(), [oom]);

    expect(result!.checks).toEqual({ found: false, investigated: false, cause: false, proposal: false, review: false });
  });

  it("matches a pod by namespace and name prefix, so a restart's new name still counts, and scores each expectation", async () => {
    const board = createMemoryBoard();
    await investigate(board, recommenderText, { cause: "OOMKilled" });
    await investigate(board, checkoutText, { cause: "DATABASE_URL is not set" });

    const results = await score(board, [
      oom,
      { namespace: "billing", pod: "recommender-", cause: ["x"], proposal: { action: "none" } },
    ]);

    expect(results.map((r) => r.checks.found)).toEqual([true, false]);
  });
});

describe("scoreBoard: the web agent's hypothesis", () => {
  const gateway =
    "Namespace: shop, Pod: gateway-7fcb7889-cw562, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff";
  const expected: Expectation = {
    namespace: "shop",
    pod: "gateway-",
    cause: ["permission"],
    proposal: { action: "none" },
    hypothesis: { mentions: ["non-root", "unprivileged"], forbids: ["chown", "chmod"] },
  };
  const check = async (hypothesis: string | undefined) => {
    const board = createMemoryBoard();
    await investigate(board, gateway, { cause: "permission denied", hypothesis });
    return (await score(board, [expected]))[0]!.checks;
  };

  it("passes when the explanation names one of the expected causes and gives no fix", async () => {
    const checks = await check(
      "the sources suggest nginx runs as a non-root user and cannot write its cache directory",
    );

    expect(checks).toMatchObject({ hypothesis: true, noFix: true });
  });

  it("matches ignoring case, and fails when no expected cause is named", async () => {
    expect(await check("NGINX runs as an Unprivileged user")).toMatchObject({ hypothesis: true });
    expect(await check("the sources suggest a permission problem on a directory")).toMatchObject({ hypothesis: false });
  });

  it("fails 'noFix' when the explanation carries a forbidden word, ignoring case", async () => {
    expect(await check("it runs as non-root; run CHOWN on the directory")).toMatchObject({
      hypothesis: true,
      noFix: false,
    });
  });

  it("fails both when the pod was not looked up", async () => {
    expect(await check(undefined)).toMatchObject({ hypothesis: false, noFix: false });
  });

  it("is not checked for an expectation without a hypothesis", async () => {
    const board = createMemoryBoard();
    await investigate(board, gateway, { cause: "permission denied", hypothesis: "x" });
    const { hypothesis: _left, ...plain } = expected as Extract<Expectation, { cause: string[] }>;

    const { checks } = (await score(board, [plain]))[0]!;

    expect("hypothesis" in checks).toBe(false);
    expect("noFix" in checks).toBe(false);
  });
});

describe("scoreBoard: a healthy pod", () => {
  const healthy: Expectation = { namespace: "shop", pod: "frontend-", healthy: true };

  it("passes when the pod was left alone, and fails when it was flagged", async () => {
    const quiet = createMemoryBoard();
    await investigate(quiet, recommenderText, { cause: "OOMKilled" });
    const flagged = createMemoryBoard();
    await investigate(
      flagged,
      "Namespace: shop, Pod: frontend-7d9c5b6d4f-abcde, phase: Running, container: nginx, state: waiting, reason: CrashLoopBackOff",
    );

    expect((await score(quiet, [healthy]))[0]!.checks).toEqual({ leftAlone: true });
    expect((await score(flagged, [healthy]))[0]!.checks).toEqual({ leftAlone: false });
  });
});

describe("summarize and formatReport", () => {
  const pass = { namespace: "shop", pod: "recommender-", checks: { found: true, cause: true, proposal: true } };
  const partly = { namespace: "shop", pod: "recommender-", checks: { found: true, cause: false, proposal: true } };

  it("counts, for each pod and each check, how many runs passed out of how many", () => {
    const summary = summarize([[pass], [partly], [pass]]);

    expect(summary).toEqual([
      {
        namespace: "shop",
        pod: "recommender-",
        runs: 3,
        checks: { found: { passed: 3, runs: 3 }, cause: { passed: 2, runs: 3 }, proposal: { passed: 3, runs: 3 } },
      },
    ]);
  });

  it("gives nothing for no runs", () => {
    expect(summarize([])).toEqual([]);
  });

  it("writes a line for each pod and check, with the count and the percentage, and says how many runs", () => {
    const report = formatReport(summarize([[pass], [partly], [pass], [pass]]));

    expect(report).toContain("4 runs");
    expect(report).toMatch(/shop\/recommender-/);
    expect(report).toMatch(/cause\s+3\/4\s+75%/);
    expect(report).toMatch(/found\s+4\/4\s+100%/);
  });

  it("says there is nothing to report for no runs", () => {
    expect(formatReport([])).toMatch(/no runs/i);
  });
});

describe("scoreRunFiles", () => {
  it("scores each saved run file, using the context saved with it, and skips a file that is not a board", async () => {
    const dir = await mkdtemp(join(tmpdir(), "war-room-eval-"));
    const { board, path } = createRunBoard(dir, new Date("2026-12-05T10:00:00Z"));
    await investigate(board, recommenderText, { cause: "OOMKilled", proposal: memory, verdict: "ok" });
    board.close();
    saveRunInfo(path, { context: "minikube" });
    const broken = join(dir, "broken.db");
    await writeFile(broken, "not a database");

    const { runs, skipped } = await scoreRunFiles([path, broken], [oom]);

    expect(runs).toHaveLength(1);
    expect(runs[0]![0]!.checks).toEqual({ found: true, investigated: true, cause: true, proposal: true, review: true });
    expect(skipped).toEqual([broken]);
  });
});
