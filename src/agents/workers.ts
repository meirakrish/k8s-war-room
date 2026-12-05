// The agents that take tasks from the board. Triage is not one of them: it is code, and it only creates tasks.
import type { StructuredToolInterface } from "@langchain/core/tools";

export const WORKER_NAMES = ["logs", "events", "web"] as const;

export type WorkerName = (typeof WORKER_NAMES)[number];

/** What differs from one worker to the next. A missing field or a misspelled name is a type error. */
export interface WorkerAgent {
  name: WorkerName;
  /** Takes the text from describeSkills and returns the system prompt. */
  systemPrompt: (skillsList: string) => string;
  /** The one tool this agent reads the cluster with. */
  clusterTool: StructuredToolInterface;
}
