// Runs the team once: Triage (code) puts work on the board, Logs (a model) does it, then the board is printed. Run: pnpm war-room
import { join } from "node:path";
import { createLlmClient, resolveLlmConfig } from "@meirakrish/llm-kit";
import { runAgentLoop, type LoopOptions, type LoopResult } from "./agents/loop.ts";
import { logsSystemPrompt } from "./agents/logs.ts";
import { runWithRetry } from "./agents/retry.ts";
import { triage } from "./agents/triage.ts";
import { createMemoryBoard } from "./board/memory.ts";
import { formatBoard } from "./board/view.ts";
import { submitFindingTool } from "./board/tools.ts";
import { listPodsTool, podLogsTool } from "./k8s/tools.ts";
import { describeSkills } from "./skills/describe.ts";
import { loadSkills } from "./skills/loader.ts";
import { loadSkillTool } from "./skills/tool.ts";
import { AIMessage } from "@langchain/core/messages";

const context = "war-room";
const namespace = "shop";

const llm = await createLlmClient(resolveLlmConfig());
console.log("model", llm.model);

const skills = loadSkills(join(import.meta.dirname, "..", "skills"));
const board = createMemoryBoard();

// The model transcripts are long; they are for debugging: pnpm war-room --verbose
const verbose = process.argv.includes("--verbose");
function printTranscript(result: LoopResult): void {
  if (!verbose) return;
  console.log("answer:", result.answer);
  for (const m of result.messages) {
    console.log("Message type:", m.type, "content:", m.content);

    if (m instanceof AIMessage && m.tool_calls && m.tool_calls.length > 0) {
      console.log("tool calls", m.tool_calls);
    }
  }
}

// Triage reads the pods through the same tool a model would use, so the namespace is checked the same way.
console.log("triage is looking at the namespace...");
const pods = JSON.parse(String(await listPodsTool({ context }).invoke({ namespace })));
await triage(board, namespace, pods);

for (const task of await board.listAllTasks()) {
  if (task.forAgent !== "logs") {
    continue;
  }

  const claimRes: boolean = await board.claimTask("logs", task.id);
  if (!claimRes) {
    continue;
  }

  const loopOptions: LoopOptions = {
    llm,
    system: logsSystemPrompt(describeSkills(skills)),
    task: task.description,
    tools: [
      podLogsTool({ context }),
      loadSkillTool(skills),
      submitFindingTool({ board, agent: "logs", taskId: task.id }),
    ],
    maxSteps: 10,
  };
  console.log(`logs is working on task ${task.id}...`);
  // submit_finding completes the task, so a closed task means the result is on the board.
  const isDone = async () => (await board.listAllTasks()).some((t) => t.id === task.id && t.status === "closed");
  const result = await runWithRetry(
    () => runAgentLoop(loopOptions),
    isDone,
    (why, attempt) => console.warn(`logs, task ${task.id}, attempt ${attempt} of 2: ${why}`),
  );
  if (result) printTranscript(result);

  if (!(await isDone())) {
    console.warn(`task ${task.id} got no result, so it stays in progress`);
  }
}

console.log(`\n${formatBoard(await board.listAllTasks(), await board.listAllPosts())}`);
