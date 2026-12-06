// Runs the team once: Triage (code) puts work on the board, the model agents (see `agents`) do it one task at a time,
// then the board is printed. Run: pnpm war-room
import { join } from "node:path";
import { createLlmClient, resolveLlmConfig } from "@meirakrish/llm-kit";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { runAgentLoop, type LoopOptions, type LoopResult } from "./agents/loop.ts";
import { runWithRetry } from "./agents/retry.ts";
import { scanNamespaces } from "./agents/scan.ts";
import { createMcpBoard } from "./mcp/board-client.ts";
import { formatBoard } from "./board/view.ts";
import { getClusterInfo } from "./k8s/cluster.ts";
import { listNamespaces } from "./k8s/namespaces.ts";
import { listPodsTool } from "./k8s/tools.ts";
import { describeSkills } from "./skills/describe.ts";
import { loadSkills } from "./skills/loader.ts";
import { AIMessage } from "@langchain/core/messages";
import { startViewServer } from "./view/server.ts";
import { parseCliArgs } from "./args.ts";
import { openInBrowser, wantsBrowser } from "./view/open.ts";
import { createLookupTask } from "./agents/lookup.ts";
import { createRemediationTasks } from "./agents/remediation.ts";
import { createReviewTasks } from "./agents/review.ts";
import { createWorkers } from "./agents/roster.ts";

const serverPort = 5555;

// llm-kit turns thinking off by default. With it off, qwen3.5 sometimes returned an empty reply instead of a tool call.
const { context, verbose } = parseCliArgs(process.argv, process.env);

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

const view = await startViewServer(board, serverPort, { context, model: llm.model }).catch(
  async (error: NodeJS.ErrnoException) => {
    await board.close();
    if (error.code !== "EADDRINUSE") throw error;
    console.error(`Port ${serverPort} is already in use. Is another war-room run still open? Stop it with Ctrl+C.`);
    process.exit(1);
  },
);
// Approving a proposal needs this run's token, so the link that opens the view carries it.
const viewLink = `${view.url}/?token=${view.token}`;
console.log("Board view:", viewLink);
// Open it for the engineer, with the token, so the link need not be copied. `--no-open` or WAR_ROOM_OPEN=0 turns this off.
if (wantsBrowser(process.argv, process.env) && !openInBrowser(viewLink)) {
  console.log("Could not open a browser. Open the link above.");
}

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

/** Ends the run before any agent starts: closes the view and the board process, so nothing is left running. */
async function stopBeforeAgents(message: string, exitCode: number): Promise<never> {
  (exitCode === 0 ? console.log : console.error)(message);
  await view.close();
  await board.close();
  process.exit(exitCode);
}

// The version and the nodes are for the header. Whatever cannot be read is explained there, and the run goes on.
void getClusterInfo({ context }).then((cluster) => view.update({ cluster }));

// Every namespace that is not a system one is scanned, one after another, onto the same board.
const namespaces = await listNamespaces({ context }).catch((error: Error) => stopBeforeAgents(error.message, 1));
if (namespaces.length === 0) {
  await stopBeforeAgents(`No namespaces to scan in context "${context}" (system namespaces are skipped).`, 0);
}

// Triage reads the pods through the same tool a model would use, so each namespace is checked the same way.
console.log(`triage is scanning ${namespaces.length} namespace(s) in context "${context}": ${namespaces.join(", ")}`);
const scans = await scanNamespaces({
  board,
  namespaces,
  listPods: async (namespace) => JSON.parse(String(await listPodsTool({ context }).invoke({ namespace }))),
});
for (const { namespace, pods, unhealthy, error } of scans) {
  console.log(
    error ? `  ${namespace}: could not be scanned: ${error}` : `  ${namespace}: ${pods} pods, ${unhealthy} unhealthy`,
  );
}
view.update({ scans, status: "investigating" });
if (scans.every((scan) => scan.error)) {
  await stopBeforeAgents("Triage could not scan any namespace, so there is nothing to investigate.", 1);
}

// What differs between the model agents (see roster.ts). Everything else (claim, run, retry, check) is the same for all.
// Throws when BRAVE_API_KEY is missing, before any agent starts.
const agents = createWorkers({ context, skills, apiKey: process.env.BRAVE_API_KEY ?? "" });

for (const { name: agent, systemPrompt, tools: buildTools } of agents) {
  // The remediator and the reviewer come last. Their tasks are made when their turn comes: the remediator's once everything
  // else is known about a pod, the reviewer's once there is a proposal.
  if (agent === "remediator") {
    for (const id of await createRemediationTasks(board)) {
      console.log(`remediation task ${id} is waiting for the remediator`);
    }
  }
  if (agent === "reviewer") {
    for (const id of await createReviewTasks(board)) {
      console.log(`review task ${id} is waiting for the reviewer`);
    }
  }
  for (const task of await board.listOpenTasks(agent)) {
    const claimRes: boolean = await board.claimTask(agent, task.id);
    if (!claimRes) {
      continue;
    }
    view.update({ agent, taskId: task.id });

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
    view.update({ taskId: undefined });
  }
}

view.update({ status: "finished", agent: undefined, taskId: undefined });
console.log(`\n${formatBoard(await board.listAllTasks(), await board.listAllPosts())}`);
// The view server keeps the script running, so the page stays readable after the agents are done.
console.log(`\nDone. The board view is still at ${viewLink} . Press Ctrl+C to stop.`);
