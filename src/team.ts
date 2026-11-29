// Runs the team once: Triage puts work on the board, Logs does it, then the board is printed. Run: pnpm team
import { join } from "node:path";
import { createLlmClient, resolveLlmConfig } from "@meirakrish/llm-kit";
import { runAgentLoop } from "./agents/loop.ts";
import { logsSystemPrompt } from "./agents/logs.ts";
import { triageSystemPrompt, triageTask } from "./agents/triage.ts";
import { createMemoryBoard } from "./board/memory.ts";
import { addPostTool, createTaskTool } from "./board/tools.ts";
import { listPodsTool, podLogsTool } from "./k8s/tools.ts";
import { describeSkills } from "./skills/describe.ts";
import { loadSkills } from "./skills/loader.ts";
import { loadSkillTool } from "./skills/tool.ts";

const context = "war-room";
const namespace = "shop";

const llm = await createLlmClient(resolveLlmConfig());
console.log("model", llm.model);

const skills = loadSkills(join(import.meta.dirname, "..", "skills"));
const board = createMemoryBoard();

// TODO 1: run Triage once.
//   system: triageSystemPrompt, task: triageTask(namespace)
//   tools: list pods, create a task, add a post (as agent "triage")

// TODO 2: for each open task for "logs", one at a time:
//   claim it (skip it if the claim is refused)
//   run Logs: system: logsSystemPrompt(...), task: the task's description
//   tools: pod logs, load a skill, add a post (as agent "logs", for this task)
//   complete the task

// TODO 3: print all the tasks and all the posts
