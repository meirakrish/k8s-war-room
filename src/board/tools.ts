import { type StructuredToolInterface, tool } from "@langchain/core/tools";
import { z } from "zod";
import { WORKER_NAMES } from "../agents/workers.ts";
import type { Board, PostType } from "./types.ts";

// The agents a task can be for.
const taskAgents = [...WORKER_NAMES];
export const createTaskToolSchema = z.object({
  description: z.string().max(500, "Must be at most 500 characters").min(5),
  forAgent: z.enum(taskAgents),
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

// The parts of a result, one field each, so a missing part is rejected by the schema.
const resultField = (what: string) => z.string().min(5).max(500, "Must be at most 500 characters").describe(what);

export const submitFindingSchema = z.object({
  cause: resultField("The cause in plain words, or 'not determined: ...' when the tools do not show it"),
  evidence: resultField("What the cause rests on: reason, exit code, restart count, the quoted log line"),
  notVisible: resultField("What the tools cannot show about this pod"),
});

/**
 * The only way an agent delivers the result of its task: it completes the task and posts the finding.
 * The agent must have claimed the task. A task that is already completed is refused, so there is one result per task.
 */
export const submitFindingTool = (_opts: { board: Board; agent: string; taskId: string }): StructuredToolInterface =>
  tool(
    async ({ cause, evidence, notVisible }: { cause: string; evidence: string; notVisible: string }) => {
      if (!(await _opts.board.completeTask(_opts.agent, _opts.taskId))) {
        throw new Error("This task is not yours to complete, or its result was already submitted");
      }
      const text = `Cause: ${cause}\nNot visible: ${notVisible}`;
      await _opts.board.addPost(_opts.agent, "finding", text, evidence, _opts.taskId);
      return "finding submitted, the task is complete";
    },
    {
      name: "submit_finding",
      description:
        "Delivers the result of your task and completes it. Call it once, after you have looked at the evidence. " +
        "This is the only thing the team sees from you. Report only what the tools and the task showed.",
      schema: submitFindingSchema,
    },
  );

export const submitHypothesisSchema = z.object({
  explanation: resultField("What the search results say the cause usually is, phrased as what the sources suggest"),
  notVerified: resultField("What the search does not confirm about this pod or cluster"),
});

const MAX_EVIDENCE = 500;
const NO_SOURCES = "no sources: the search returned no results";

/** The links as evidence, whole links only: a cut link is worse than a missing one. */
const linksAsEvidence = (urls: readonly string[]): string => {
  const kept: string[] = [];
  for (const url of urls) {
    if ([...kept, url].join(", ").length > MAX_EVIDENCE) break;
    kept.push(url);
  }
  return kept.length > 0 ? kept.join(", ") : NO_SOURCES;
};

/**
 * How the web agent delivers the result of its task: it completes the task and posts a hypothesis, never a finding,
 * because web text is untrusted and nothing may act on it without a person. The agent must have claimed the task.
 * A task that is already completed is refused, so there is one result per task.
 *
 * The links come from code, not from the model: `sources` returns the links of the results the search tool gave, or
 * undefined if it has not run. A model copying a link can get a character wrong, and a wrong link looks like a real one.
 */
export const submitHypothesisTool = (_opts: {
  board: Board;
  agent: string;
  taskId: string;
  sources: () => readonly string[] | undefined;
}): StructuredToolInterface =>
  tool(
    async ({ explanation, notVerified }: { explanation: string; notVerified: string }) => {
      const urls = _opts.sources();
      if (urls === undefined) {
        throw new Error("Call web_search before submit_hypothesis: there are no search results yet");
      }
      if (!(await _opts.board.completeTask(_opts.agent, _opts.taskId))) {
        throw new Error("This task is not yours to complete, or its result was already submitted");
      }
      const text = `Explanation: ${explanation}\nNot verified: ${notVerified}`;
      await _opts.board.addPost(_opts.agent, "hypothesis", text, linksAsEvidence(urls), _opts.taskId);
      return "hypothesis submitted, the task is complete";
    },
    {
      name: "submit_hypothesis",
      description:
        "Delivers the result of your web lookup and completes your task. Call it once, after web_search. It is a " +
        "hypothesis, not a finding: say what the sources suggest and what the search does not confirm. The links of " +
        "the results are attached for you. If the search found nothing, say that.",
      schema: submitHypothesisSchema,
    },
  );
