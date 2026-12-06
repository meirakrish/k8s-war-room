import { describe, expect, it } from "vitest";
import { createReviewTasks } from "../src/agents/review.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { WorkloadSummary } from "../src/k8s/workload.ts";
import { proposalToPost, type Proposal } from "../src/remediation/proposal.ts";
import { applyChecks, checkProposal, parseMemory, proposalChecker } from "../src/remediation/checks.ts";
import { reviewFromPost, submitReviewTool } from "../src/remediation/review.ts";

// The Reviewer is a 9B model, so what code can check, code checks: the model cannot approve past a failed check, because
// a failed check turns the verdict into a block whatever the model said.

const workload: WorkloadSummary = {
  kind: "Deployment",
  name: "recommender",
  namespace: "shop",
  replicas: 1,
  containers: [
    { name: "app", image: "python:3.13-alpine", memoryLimit: "64Mi", memoryRequest: "32Mi" },
    { name: "sidecar", image: "busybox:1.37" },
  ],
};

const memory = (container: string, limit: string): Proposal => ({
  namespace: "shop",
  workload: "recommender",
  summary: "Raise the memory limit of app",
  reason: "It was killed for exceeding its limit",
  risk: "The pod needs more memory on its node",
  change: { action: "set_memory_limit", container, memory: limit },
});
const image = (container: string, ref: string): Proposal => ({
  ...memory(container, "1Mi"),
  summary: "Use another image",
  change: { action: "set_image", container, image: ref },
});

describe("parseMemory", () => {
  it.each([
    ["64Mi", 64 * 1024 ** 2],
    ["1Gi", 1024 ** 3],
    ["512Ki", 512 * 1024],
    ["2Ti", 2 * 1024 ** 4],
    ["128M", 128e6],
    ["1G", 1e9],
    ["500k", 500e3],
    ["1048576", 1048576],
    ["1.5Gi", 1.5 * 1024 ** 3],
  ])("reads %s as bytes", (quantity, bytes) => {
    expect(parseMemory(quantity)).toBe(bytes);
  });

  it.each(["", "lots", "64 Mi", "Mi", "-1Gi", "1e3Mi", "64mi"])("does not read %j", (quantity) => {
    expect(parseMemory(quantity)).toBeUndefined();
  });
});

describe("checkProposal", () => {
  it("finds nothing wrong with a memory limit that is raised, or an image that is different", () => {
    expect(checkProposal(memory("app", "256Mi"), workload)).toEqual([]);
    expect(checkProposal(image("app", "python:3.14-alpine"), workload)).toEqual([]);
  });

  it("finds nothing to check in a manual proposal", () => {
    expect(checkProposal({ ...memory("app", "1Mi"), change: { action: "manual" } }, workload)).toEqual([]);
  });

  it.each([memory("web", "256Mi"), image("web", "python:3.14-alpine")])(
    "says so when the container is not in the Deployment, and names the ones it has",
    (proposal) => {
      const problems = checkProposal(proposal, workload);

      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("web");
      expect(problems[0]).toContain("app");
      expect(problems[0]).toContain("sidecar");
    },
  );

  it.each([
    ["lowered", "32Mi"],
    ["the same", "64Mi"],
    ["lower, written in other units", "32768Ki"],
  ])("says so when the memory limit is %s", (_why, limit) => {
    const problems = checkProposal(memory("app", limit), workload);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("64Mi");
  });

  it("compares quantities, not text: 1Gi is higher than 512Mi, and 100Mi is higher than 64Mi", () => {
    const big = { ...workload, containers: [{ name: "app", image: "x:1", memoryLimit: "512Mi" }] };

    expect(checkProposal(memory("app", "1Gi"), big)).toEqual([]);
    expect(checkProposal(memory("app", "100Mi"), workload)).toEqual([]);
    expect(checkProposal(memory("app", "1Mi"), big)).toHaveLength(1);
  });

  it("accepts any limit when the container has none now, since there is nothing to lower", () => {
    expect(checkProposal(memory("sidecar", "1Mi"), workload)).toEqual([]);
  });

  it("accepts the limit when the current one cannot be read, instead of guessing", () => {
    const odd = { ...workload, containers: [{ name: "app", image: "x:1", memoryLimit: "lots" }] };

    expect(checkProposal(memory("app", "1Mi"), odd)).toEqual([]);
  });

  it("says so when the image is the one the container already has", () => {
    const problems = checkProposal(image("app", "python:3.13-alpine"), workload);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("python:3.13-alpine");
  });

  it("reports every problem, and skips the limit comparison for a container that is not there", () => {
    expect(checkProposal({ ...memory("web", "1Mi"), workload: "checkout" }, workload)).toHaveLength(2);
    expect(checkProposal({ ...memory("app", "1Mi"), workload: "checkout" }, workload)).toHaveLength(2);
  });

  it("says so when the Deployment it was given is not the one the proposal changes", () => {
    const problems = checkProposal({ ...memory("app", "256Mi"), workload: "checkout" }, workload);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("checkout");
  });
});

describe("applyChecks", () => {
  const review = {
    verdict: "ok",
    reasons: "The container exists and the limit is higher.",
    checked: "get_workload: app has a 64Mi limit.",
  } as const;

  it("leaves the review as it is when no check failed, whatever the verdict", () => {
    expect(applyChecks(review, [])).toEqual(review);
    expect(applyChecks({ ...review, verdict: "block" }, [])).toEqual({ ...review, verdict: "block" });
  });

  it("turns an ok into a block when a check failed, and puts the problems first", () => {
    const result = applyChecks(review, ["container web is not in the Deployment", "the limit is not higher"]);

    expect(result.verdict).toBe("block");
    expect(result.reasons).toMatch(/^Code checks failed/);
    expect(result.reasons).toContain("container web is not in the Deployment");
    expect(result.reasons).toContain("the limit is not higher");
    expect(result.reasons).toContain(review.reasons); // what the model said is kept
    expect(result.checked).toContain(review.checked);
  });

  it("keeps a block a block", () => {
    expect(applyChecks({ ...review, verdict: "block" }, ["x is wrong"]).verdict).toBe("block");
  });

  it("stays within 500 characters, with the problems kept and the model's text cut", () => {
    const long = { ...review, reasons: "r".repeat(500), checked: "c".repeat(500) };
    const result = applyChecks(long, ["container web is not in the Deployment"]);

    expect(result.reasons.length).toBeLessThanOrEqual(500);
    expect(result.checked.length).toBeLessThanOrEqual(500);
    expect(result.reasons).toContain("container web is not in the Deployment");
  });
});

/** A board with a delivered proposal and the review task code made for it, as in a real run. */
async function reviewed(proposal: Proposal) {
  const board = createMemoryBoard();
  const remediation = await board.addTask(
    "remediation",
    "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, owner: Deployment/recommender\nCause: killed for exceeding its limit",
    "remediator",
  );
  await board.claimTask("remediator", remediation);
  const post = proposalToPost(proposal);
  await board.addPost("remediator", post.type, post.text, post.evidence, remediation);
  await board.completeTask("remediator", remediation);
  const [taskId] = await createReviewTasks(board);
  await board.claimTask("reviewer", taskId!);
  return { board, taskId: taskId! };
}

describe("proposalChecker", () => {
  it("reads the proposal from the board, fetches its Deployment, and returns the problems found", async () => {
    const { board, taskId } = await reviewed(memory("web", "256Mi"));
    const asked: unknown[] = [];

    const problems = await proposalChecker({
      board,
      taskId,
      getWorkload: async (namespace, name) => (asked.push([namespace, name]), workload),
    })();

    expect(asked).toEqual([["shop", "recommender"]]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("web");
  });

  it("returns nothing for a sound proposal", async () => {
    const { board, taskId } = await reviewed(memory("app", "256Mi"));

    expect(await proposalChecker({ board, taskId, getWorkload: async () => workload })()).toEqual([]);
  });

  it("fails closed when the Deployment cannot be read: the problem says so", async () => {
    const { board, taskId } = await reviewed(memory("app", "256Mi"));

    const problems = await proposalChecker({
      board,
      taskId,
      getWorkload: async () => {
        throw new Error("Error from server (NotFound)");
      },
    })();

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/could not be read/i);
    expect(problems[0]).toContain("NotFound");
  });

  it("fails closed when the task has no proposal behind it", async () => {
    const board = createMemoryBoard();
    const taskId = await board.addTask("review", "Namespace: shop, owner: Deployment/recommender", "reviewer");

    const problems = await proposalChecker({ board, taskId, getWorkload: async () => workload })();

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/proposal/i);
  });
});

describe("submit_review with checks", () => {
  const okVerdict = {
    verdict: "ok",
    reasons: "The container exists and the new limit is higher.",
    checked: "get_workload showed app with a 64Mi limit.",
  };

  it("posts a block, not the ok the model sent, when a check fails, and completes the task", async () => {
    const { board, taskId } = await reviewed(memory("web", "256Mi"));
    const tool = submitReviewTool({
      board,
      agent: "reviewer",
      taskId,
      checks: proposalChecker({ board, taskId, getWorkload: async () => workload }),
    });

    await tool.invoke(okVerdict);

    const post = (await board.listAllPosts()).find((p) => p.author === "reviewer")!;
    expect(reviewFromPost(post)).toMatchObject({ verdict: "block" });
    expect(reviewFromPost(post)!.reasons).toContain("web");
    expect((await board.listAllTasks()).find((t) => t.id === taskId)).toMatchObject({ status: "closed" });
  });

  it("posts the model's verdict as it is when every check passes", async () => {
    const { board, taskId } = await reviewed(memory("app", "256Mi"));
    const tool = submitReviewTool({
      board,
      agent: "reviewer",
      taskId,
      checks: proposalChecker({ board, taskId, getWorkload: async () => workload }),
    });

    await tool.invoke(okVerdict);

    const post = (await board.listAllPosts()).find((p) => p.author === "reviewer")!;
    expect(reviewFromPost(post)).toEqual(okVerdict);
  });
});
