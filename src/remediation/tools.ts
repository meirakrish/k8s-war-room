import { type StructuredToolInterface, tool } from "@langchain/core/tools";
import { z } from "zod";
import type { Board } from "../board/types.ts";
import { proposalSchema, proposalToPost, type Proposal } from "./proposal.ts";

/**
 * What the model fills in. The fields are flat, not a nested `change` object: a small model sent the nested object as a
 * string, over and over, and never delivered. The change is put together from the flat fields in the tool. A field left
 * empty counts as not given.
 */
export const proposeFixSchema = z
  .object({
    summary: proposalSchema.shape.summary,
    reason: proposalSchema.shape.reason,
    risk: proposalSchema.shape.risk,
    action: z
      .enum(["set_memory_limit", "set_image", "manual"])
      .describe("set_memory_limit, set_image, or manual when a person has to decide"),
    container: z.string().optional().describe("The container to change, for set_memory_limit and set_image"),
    memory: z.string().optional().describe("The new memory limit such as 128Mi or 1Gi, for set_memory_limit only"),
    image: z.string().optional().describe("The new image, for set_image only"),
  })
  .strict();

type ProposeFixInput = z.infer<typeof proposeFixSchema>;

/** Which of the optional fields each action takes. A field outside its action is a mistake, so it is refused. */
const FIELDS_OF = {
  set_memory_limit: ["container", "memory"],
  set_image: ["container", "image"],
  manual: [],
} as const;

function changeFrom(input: ProposeFixInput): unknown {
  const allowed: readonly string[] = FIELDS_OF[input.action];
  const given = (["container", "memory", "image"] as const).filter((field) => input[field]);

  const missing = allowed.filter((field) => !given.includes(field as never));
  if (missing.length > 0) {
    throw new Error(`${input.action} needs ${missing.join(" and ")}`);
  }
  const extra = given.filter((field) => !allowed.includes(field));
  if (extra.length > 0) {
    throw new Error(
      `${input.action} does not take ${extra.join(" or ")}${allowed.length ? "" : ": it takes no other field"}`,
    );
  }

  return { action: input.action, ...Object.fromEntries(allowed.map((field) => [field, input[field as "container"]])) };
}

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
    async (input: ProposeFixInput) => {
      // checked as a whole before anything changes, so a target that is not valid cannot half-finish the task
      const proposal: Proposal = proposalSchema.parse({
        ..._opts.target,
        summary: input.summary,
        reason: input.reason,
        risk: input.risk,
        change: changeFrom(input),
      });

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
        "change, it does not make one: nothing happens until a person approves it. Give a summary, the reason and the " +
        "risk, and an action: set_memory_limit (with container and memory), set_image (with container and image), or " +
        "manual when a person has to decide (with no other field). The Deployment is the one named in your task. Do not " +
        "write a command.",
      schema: proposeFixSchema,
    },
  );
