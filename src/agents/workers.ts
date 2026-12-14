// The agents that take tasks from the board. Triage is not one of them: it is code, and it only creates tasks.
import type { StructuredToolInterface } from "@langchain/core/tools";
import type { Board, Task } from "../board/types.ts";

export const WORKER_NAMES = ["logs", "events", "services", "web", "remediator", "reviewer"] as const;

export type WorkerName = (typeof WORKER_NAMES)[number];

/** What differs from one worker to the next. A missing field or a misspelled name is a type error. */
export interface WorkerAgent {
  name: WorkerName;
  /** Takes the text from describeSkills and returns the system prompt. */
  systemPrompt: (skillsList: string) => string;
  /** Builds the tools for one task. The agent name and the task id are fixed here, so a model cannot choose them. */
  tools: (context: { board: Board; task: Task }) => StructuredToolInterface[];
}
