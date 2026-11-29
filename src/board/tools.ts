import { type StructuredToolInterface, tool } from "@langchain/core/tools";
import { z } from "zod";
import type { Board, PostType } from "./types.ts";

const agentList = ["logs"];
export const createTaskToolSchema = z.object({
  description: z.string().max(500, "Must be at most 500 characters").min(5),
  forAgent: z.enum(agentList),
});

export const addPostToolSchema = z.object({
  type: z.enum(["finding", "hypothesis", "decision"]),
  text: z.string().max(500, "Must be at most 500 characters").min(5),
  evidence: z.string().max(500, "Must be at most 500 characters").min(5),
});

export const createTaskTool = (_opts: { board: Board; agent: string }): StructuredToolInterface =>
  tool(
    async ({ description, forAgent }: { description: string; forAgent: string }) => {
      return _opts.board.addTask(_opts.agent, description, forAgent);
    },
    {
      name: "create_task",
      description:
        "Creates a task on the shared board for another agent. Call it once for each unhealthy pod whose logs need to be read. " +
        "The other agent sees only the task's text, so the description must name the namespace and the exact pod name, " +
        "and say what is wrong with the pod. forAgent is the agent that should do the work. Returns the new task's id.",
      schema: createTaskToolSchema,
    },
  );

export const addPostTool = (_opts: { board: Board; agent: string; taskId?: string }): StructuredToolInterface =>
  tool(
    async ({ type, text, evidence }: { type: PostType; text: string; evidence: string }) => {
      await _opts.board.addPost(_opts.agent, type, text, evidence, _opts.taskId);
      return "post added";
    },
    {
      name: "add_post",
      description:
        "Records what you learned on the shared board, where the other agents and the engineer read it. " +
        "type is finding (what the tools showed), hypothesis (a possible cause that is not proven) or decision (what to do or not do). " +
        "text says it in one or two sentences, and evidence quotes the log line, event or pod field it rests on. " +
        "Report only what the tools showed.",
      schema: addPostToolSchema,
    },
  );
