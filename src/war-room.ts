// Runs the team once: Triage (code) puts work on the board, the model agents (see `agents`) do it one task at a time,
// then the board is printed. Run: pnpm war-room
import { join } from "node:path";
import { createLlmClient, resolveLlmConfig } from "@meirakrish/llm-kit";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { runAgentLoop, type LoopOptions, type LoopResult } from "./agents/loop.ts";
import { runWithRetry } from "./agents/retry.ts";
import { triage } from "./agents/triage.ts";
import { createMcpBoard } from "./mcp/board-client.ts";
import { formatBoard } from "./board/view.ts";
import { listPodsTool } from "./k8s/tools.ts";
import { describeSkills } from "./skills/describe.ts";
import { loadSkills } from "./skills/loader.ts";
import { AIMessage } from "@langchain/core/messages";
import { startViewServer } from "./view/server.ts";
import { parseCliArgs } from "./args.ts";
import { createLookupTask } from "./agents/lookup.ts";
import { createWorkers } from "./agents/roster.ts";

const namespace = "shop";
const serverPort = 5555;

// llm-kit turns thinking off by default. With it off, qwen3.5 sometimes returned an empty reply instead of a tool call.
const { context, verbose } = parseCliArgs(process.argv);

const llm = await createLlmClient(resolveLlmConfig(), { think: true });
console.log("Model:", llm.model);

const skills = loadSkills(join(import.meta.dirname, "..", "skills"));
const skillsDesc = describeSkills(skills);
// The board lives in board-mcp, started here as a child process. It keeps the board in memory, so it ends with this run.
const board = await createMcpBoard(
  new StdioClientTransport({
    command: process.execPath,
    args: ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "mcp", "board-main.ts")],
  }),
);

const view = await startViewServer(board, serverPort).catch(async (error: NodeJS.ErrnoException) => {
  await board.close();
  if (error.code !== "EADDRINUSE") throw error;
  console.error(`Port ${serverPort} is already in use. Is another war-room run still open? Stop it with Ctrl+C.`);
  process.exit(1);
});
console.log("Board view:", view.url);

// Registered before the agents start, so Ctrl+C cleans up at any moment.
process.once("SIGINT", async () => {
  console.log("\nCtrl+C detected. Cleaning up...");
  await view.close();
  await board.close(); // ends the board-mcp child process
  process.exit(0);
});

// The model transcripts are long; they are for debugging: pnpm war-room --verbose
// const verbose = process.argv.includes("--verbose");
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

// What differs between the model agents (see roster.ts). Everything else (claim, run, retry, check) is the same for all.
// Throws when BRAVE_API_KEY is missing, before any agent starts.
const agents = createWorkers({ context, skills, apiKey: process.env.BRAVE_API_KEY ?? "" });

for (const { name: agent, systemPrompt, tools: buildTools } of agents) {
  for (const task of await board.listOpenTasks(agent)) {
    const claimRes: boolean = await board.claimTask(agent, task.id);
    if (!claimRes) {
      continue;
    }

    const system = systemPrompt(skillsDesc);
    const tools = buildTools({ board, task });

    const loopOptions: LoopOptions = {
      llm,
      system,
      task: task.description,
      tools,
      maxSteps: 10,
    };
    console.log(`agent[${agent}] is working on task ${task.id}...`);
    // submit_finding and submit_hypothesis complete the task, so a closed task means the result is on the board.
    const isDone = async () => (await board.listAllTasks()).some((t) => t.id === task.id && t.status === "closed");
    const result = await runWithRetry(
      () => runAgentLoop(loopOptions),
      isDone,
      (why, attempt) => console.warn(`agent[${agent}], task ${task.id}, attempt ${attempt} of 2: ${why}`),
    );

    if (result) printTranscript(result);

    if (!(await isDone())) {
      console.warn(`task ${task.id} got no result, so it stays in progress`);
    }

    const foundTask = (await board.listAllTasks()).find((t) => t.id === task.id && t.status === "closed");
    if (foundTask) {
      const lookupTaskId = await createLookupTask(board, foundTask);
      if (typeof lookupTaskId !== "undefined") {
        console.log(`agent[${agent}] finished task ${task.id}, so lookup task ${lookupTaskId} is waiting for web`);
      }
    }
  }
}

console.log(`\n${formatBoard(await board.listAllTasks(), await board.listAllPosts())}`);
// The view server keeps the script running, so the page stays readable after the agents are done.
console.log(`\nDone. The board view is still at ${view.url} . Press Ctrl+C to stop.`);
