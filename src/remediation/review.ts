// The Reviewer reads a proposal and the evidence and says ok or block, with reasons. A block is not advice: the page cannot
// approve a blocked proposal. The verdict is a decision post, and only one written by the author `reviewer` counts.
import { type StructuredToolInterface, tool } from "@langchain/core/tools";
import { z } from "zod";
import type { Board, Post } from "../board/types.ts";
import { applyChecks } from "./checks.ts";

const text = z.string().min(5).max(500);

export const reviewSchema = z
  .object({
    verdict: z.enum(["ok", "block"]),
    /** Why, in plain words, quoting what the reviewer saw. */
    reasons: text,
    /** What the verdict rests on: what the reviewer looked at and found. */
    checked: text,
  })
  .strict();

export type Review = z.infer<typeof reviewSchema>;

/** The post that carries a review on the board: the verdict and the reasons as text, what was checked as evidence. */
export function reviewToPost(review: Review): { type: "decision"; text: string; evidence: string } {
  return { type: "decision", text: `Verdict: ${review.verdict}\nReasons: ${review.reasons}`, evidence: review.checked };
}

/**
 * The review a post carries, or undefined if it carries none. Only a decision by the author `reviewer` in exactly this
 * form counts, so a proposal, an approval or anything else cannot be taken for a verdict.
 */
export function reviewFromPost(post: Post): Review | undefined {
  if (post.type !== "decision" || post.author !== "reviewer") {
    return undefined;
  }
  const match = /^Verdict: (ok|block)\nReasons: ([\s\S]+)$/.exec(post.text);
  const parsed = reviewSchema.safeParse({ verdict: match?.[1], reasons: match?.[2], checked: post.evidence });
  return parsed.success ? parsed.data : undefined;
}

/**
 * How the Reviewer delivers its verdict: it completes its task and posts a decision. The agent name is fixed by code when
 * the tool is made, so a model cannot post as the engineer. A field the model sends that is not in the schema is refused.
 * The agent must have claimed the task, and a task that is already completed is refused.
 */
export const submitReviewTool = (_opts: {
  board: Board;
  agent: string;
  taskId: string;
  /** Code checks on the proposal. Each problem they return turns the verdict into a block. */
  checks?: () => Promise<string[]>;
}): StructuredToolInterface =>
  tool(
    async (given: Review) => {
      // a failed check blocks the proposal, whatever the model said
      const review = applyChecks(given, _opts.checks ? await _opts.checks() : []);
      if (!(await _opts.board.completeTask(_opts.agent, _opts.taskId))) {
        throw new Error("This task is not yours to complete, or its result was already submitted");
      }
      const post = reviewToPost(review);
      await _opts.board.addPost(_opts.agent, post.type, post.text, post.evidence, _opts.taskId);
      return "review submitted, the task is complete";
    },
    {
      name: "submit_review",
      description:
        "Delivers your verdict on the proposal and completes your task. Call it once, after you have read the workload. " +
        "verdict is ok or block. A block stops the proposal: it cannot be approved. Give your reasons, quoting what you saw, " +
        "and say what you checked.",
      schema: reviewSchema,
    },
  );
