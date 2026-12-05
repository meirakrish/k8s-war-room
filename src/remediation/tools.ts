import { type StructuredToolInterface, tool } from "@langchain/core/tools";
import type { Board } from "../board/types.ts";
import { proposalSchema, proposalToPost, type Proposal } from "./proposal.ts";

/** What the model fills in: everything but where the proposal points, which the task decides. */
export const proposeFixSchema = proposalSchema.omit({ namespace: true, workload: true }).strict();

/**
 * How the Remediator delivers its result: it completes its task and posts a proposal. The namespace and the Deployment
 * come from the task, fixed by code when the tool is made, so a model cannot aim a proposal anywhere else, and the agent
 * name is fixed too, so it cannot post as the engineer. A field the model sends that is not in the schema is refused, not
 * ignored. The agent must have claimed the task, and a task that is already completed is refused.
 */
export const proposeFixTool = (_opts: {
  board: Board;
  agent: string;
  taskId: string;
  target: { namespace: string; workload: string };
}): StructuredToolInterface =>
  tool(
    async (fields: Omit<Proposal, "namespace" | "workload">) => {
      // checked as a whole before anything changes, so a target that is not valid cannot half-finish the task
      const proposal = proposalSchema.parse({ ..._opts.target, ...fields });

      if (!(await _opts.board.completeTask(_opts.agent, _opts.taskId))) {
        throw new Error("This task is not yours to complete, or its result was already submitted");
      }
      const post = proposalToPost(proposal);
      await _opts.board.addPost(_opts.agent, post.type, post.text, post.evidence, _opts.taskId);
      return "proposal submitted, the task is complete";
    },
    {
      name: "propose_fix",
      description:
        "Delivers your proposal and completes your task. Call it once, after you have read the workload. It proposes a " +
        "change, it does not make one: nothing happens until a person approves it. Give a summary, the reason, the risk, " +
        "and one change: set_memory_limit, set_image, or manual when a person has to decide. The Deployment is the one " +
        "named in your task. Do not write a command.",
      schema: proposeFixSchema,
    },
  );
