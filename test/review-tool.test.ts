import { describe, expect, it } from "vitest";
import type { Post } from "../src/board/types.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import { reviewFromPost, reviewToPost, submitReviewTool } from "../src/remediation/review.ts";

// The Reviewer reads a proposal and the evidence and says ok or block, with reasons. A block is not advice: the page
// cannot approve a blocked proposal. Its verdict is a decision post, written only by the reviewer's own tool.
const input = {
  verdict: "block",
  reasons: "The proposal raises the limit of container web, but the Deployment has no container with that name.",
  checked: "get_workload showed one container, app, with a 64Mi limit and image python:3.13-alpine.",
};

async function claimedTask() {
  const board = createMemoryBoard();
  const taskId = await board.addTask(
    "review",
    "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, owner: Deployment/recommender",
    "reviewer",
  );
  await board.claimTask("reviewer", taskId);
  return { board, taskId, tool: submitReviewTool({ board, agent: "reviewer", taskId }) };
}

describe("submit_review tool", () => {
  it("is called submit_review and has a description for the model", () => {
    const tool = submitReviewTool({ board: createMemoryBoard(), agent: "reviewer", taskId: "t1" });
    expect(tool.name).toBe("submit_review");
    expect(tool.description.length).toBeGreaterThan(40);
  });

  it("posts one decision for the task and completes it", async () => {
    const { board, taskId, tool } = await claimedTask();

    await tool.invoke(input);

    expect((await board.listAllTasks())[0]).toMatchObject({ status: "closed" });
    const posts = await board.listAllPosts();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ author: "reviewer", type: "decision", taskId });
  });

  it.each(["ok", "block"] as const)("posts the verdict %s, with its reasons and what it checked", async (verdict) => {
    const { board, tool } = await claimedTask();

    await tool.invoke({ ...input, verdict });

    expect(reviewFromPost((await board.listAllPosts())[0]!)).toEqual({ ...input, verdict });
  });

  it.each(["maybe", "OK", "Block", "approve", "reject", "", "ok, but", undefined])(
    "rejects the verdict %j",
    async (verdict) => {
      const { board, tool } = await claimedTask();

      await expect(tool.invoke({ ...input, verdict } as never)).rejects.toThrow();
      expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress" });
      expect(await board.listAllPosts()).toEqual([]);
    },
  );

  it.each(["reasons", "checked"] as const)("rejects a review without %s: a verdict must say why", async (field) => {
    const { board, tool } = await claimedTask();
    const { [field]: _left, ...incomplete } = input;

    await expect(tool.invoke(incomplete)).rejects.toThrow();
    await expect(tool.invoke({ ...input, [field]: "" })).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);
  });

  it.each(["reasons", "checked"] as const)("accepts 500 characters in %s and rejects 501", async (field) => {
    const { board, tool } = await claimedTask();

    await expect(tool.invoke({ ...input, [field]: "a".repeat(501) })).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);

    await expect(tool.invoke({ ...input, [field]: "a".repeat(500) })).resolves.toBeDefined();
  });

  it.each(["author", "taskId", "approved", "proposal"])("rejects a %s sent by the model", async (field) => {
    const { board, tool } = await claimedTask();

    await expect(tool.invoke({ ...input, [field]: "x" })).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);
  });

  it("refuses a second review for the same task", async () => {
    const { board, tool } = await claimedTask();
    await tool.invoke(input);

    await expect(tool.invoke(input)).rejects.toThrow(/already/);
    expect(await board.listAllPosts()).toHaveLength(1);
  });

  it("refuses an agent that did not claim the task, and posts nothing", async () => {
    const { board, taskId } = await claimedTask();

    await expect(submitReviewTool({ board, agent: "remediator", taskId }).invoke(input)).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);
    expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress" });
  });

  it("takes the author from the code, so a model cannot post as the engineer", async () => {
    const { board, tool } = await claimedTask();

    await tool.invoke(input);

    expect((await board.listAllPosts())[0]!.author).toBe("reviewer");
  });
});

describe("reviewToPost and reviewFromPost", () => {
  const review = {
    verdict: "ok",
    reasons: "The container exists and the new limit is higher than the old one.",
    checked: "get_workload: app has a 64Mi limit.",
  } as const;
  const post = (overrides: Partial<Post> = {}): Post =>
    ({ ...reviewToPost(review), author: "reviewer", taskId: "t1", ...overrides }) as Post;

  it("turn a review into a decision post that a person can read", () => {
    const written = reviewToPost(review);

    expect(written.type).toBe("decision");
    expect(written.text).toContain("ok");
    expect(written.text).toContain(review.reasons);
    expect(written.evidence).toBe(review.checked);
  });

  it.each(["ok", "block"] as const)("give the same review back after a round trip (%s)", (verdict) => {
    expect(reviewFromPost(post({ ...reviewToPost({ ...review, verdict }) }))).toEqual({ ...review, verdict });
  });

  it("read nothing from a post by anyone but the reviewer: a proposal or an approval is not a verdict", () => {
    expect(reviewFromPost(post({ author: "remediator" }))).toBeUndefined();
    expect(reviewFromPost(post({ author: "engineer" }))).toBeUndefined();
    expect(reviewFromPost(post({ author: "web" }))).toBeUndefined();
  });

  it("read nothing from a post that is not a decision", () => {
    expect(reviewFromPost(post({ type: "finding" }))).toBeUndefined();
  });

  it.each([
    "",
    "ok",
    "Verdict: ok",
    "Verdict: maybe\nReasons: x",
    "verdict: ok\nReasons: fine",
    "Verdict: ok\nReasons: ",
    "Proposal: raise it\nWhy: x\nRisk: y",
  ])("read nothing from the text %j", (text) => {
    expect(reviewFromPost(post({ text }))).toBeUndefined();
  });

  it("take the reasons whole, even over several lines", () => {
    const reasons = "First reason.\nSecond reason, with a colon: here.";
    expect(reviewFromPost(post({ ...reviewToPost({ ...review, reasons }) }))?.reasons).toBe(reasons);
  });
});
