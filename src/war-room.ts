// Runs the team once: Triage (code) puts work on the board, the model agents (see `agents`) do it one task at a time,
// then the board is printed. Run: pnpm war-room
import { join } from "node:path";
import { createLlmClient, resolveLlmConfig } from "@meirakrish/llm-kit";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { runAgentLoop, type LoopOptions, type LoopResult } from "./agents/loop.ts";
import { runWithRetry } from "./agents/retry.ts";
import { scanNamespaces } from "./agents/scan.ts";
import { createMcpBoard } from "./mcp/board-client.ts";
import { createSwappableBoard } from "./board/swappable.ts";
import { formatBoard } from "./board/view.ts";
import { getClusterInfo } from "./k8s/cluster.ts";
import { listNamespaces } from "./k8s/namespaces.ts";
import { listPodsTool, readPodList, readServices, readWorkload } from "./k8s/tools.ts";
import { unmatchedServices } from "./k8s/services.ts";
import { collectPodSpecs, startTimes } from "./k8s/pod-specs.ts";
import { buildPodViews } from "./view/pods.ts";
import { describeSkills } from "./skills/describe.ts";
import { loadSkills } from "./skills/loader.ts";
import { AIMessage } from "@langchain/core/messages";
import { startViewServer } from "./view/server.ts";
import { parseCliArgs, parseRunMode } from "./args.ts";
import { openInBrowser, wantsBrowser } from "./view/open.ts";
import { createRunBoard, formatRuns, listRuns, saveRunInfo } from "./board/runs.ts";
import { startReplay } from "./view/replay.ts";
import { createLookupTask } from "./agents/lookup.ts";
import { createRemediationTasks } from "./agents/remediation.ts";
import { createReviewTasks } from "./agents/review.ts";
import { createWorkers } from "./agents/roster.ts";
import { parseParallel, runWithLimit } from "./agents/parallel.ts";

const serverPort = 5555;
// Each run is saved in its own file here, named by the time it started.
const runsDir = join(import.meta.dirname, "..", "runs");

const skills = loadSkills(join(import.meta.dirname, "..", "skills"));

// Two other things the script can do, and neither needs a cluster, a model or a context.
const mode = parseRunMode(process.argv);
if (mode.kind === "list") {
  console.log(formatRuns(listRuns(runsDir), runsDir));
  process.exit(0);
}
if (mode.kind === "replay") {
  const replay = await startReplay(mode.file, { port: serverPort, skills }).catch((error: NodeJS.ErrnoException) => {
    console.error(
      error.code === "EADDRINUSE"
        ? `Port ${serverPort} is already in use. Stop the other run with Ctrl+C.`
        : error.message,
    );
    process.exit(1);
  });
  const replayLink = replay.url;
  console.log(`Showing ${mode.file}, read-only. Board view:`, replayLink);
  if (wantsBrowser(process.argv, process.env)) openInBrowser(replayLink);
  process.once("SIGINT", async () => {
    await replay.close();
    process.exit(0);
  });
  await new Promise(() => {}); // the view keeps the script running until Ctrl+C
}

// llm-kit turns thinking off by default. With it off, qwen3.5 sometimes returned an empty reply instead of a tool call.
const { context, verbose } = parseCliArgs(process.argv, process.env);
const parallel = parseParallel(process.env);

const llm = await createLlmClient(resolveLlmConfig(), { think: true });
console.log("Model:", llm.model);

const skillsDesc = describeSkills(skills);
// The board lives in board-mcp, started here as a child process. It is kept in a file of its own in runs/, named by the
// time the run started, so the whole run survives and can be shown again with --replay. `--no-save` or WAR_ROOM_SAVE=0 keeps
// it in memory instead. A rescan is a new run: a new board in a new file.
const saving = !process.argv.includes("--no-save") && process.env.WAR_ROOM_SAVE !== "0";
async function openBoard() {
  const run = saving ? createRunBoard(runsDir) : undefined;
  run?.board.close(); // the file is made; board-mcp opens it
  const client = await createMcpBoard(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        "--disable-warning=ExperimentalWarning",
        join(import.meta.dirname, "mcp", "board-main.ts"),
        ...(run ? [run.path] : []),
      ],
    }),
  );
  if (run) console.log("Saving this run to", run.path);
  return { client, path: run?.path };
}
let current = await openBoard();
const swappable = createSwappableBoard(current.client);
const board = swappable.board;

const view = await startViewServer(board, serverPort, { context, model: llm.model }, skills, () => void rescan()).catch(
  async (error: NodeJS.ErrnoException) => {
    await current.client.close();
    if (error.code !== "EADDRINUSE") throw error;
    console.error(`Port ${serverPort} is already in use. Is another war-room run still open? Stop it with Ctrl+C.`);
    process.exit(1);
  },
);
// What is known about the run is saved in the same file as it changes, so a saved run can be shown with its header.
const update = (patch: Parameters<typeof view.update>[0]): void => {
  view.update(patch);
  if (current.path) saveRunInfo(current.path, { ...view.current() });
};
update({}); // the context, the model and the start time
const viewLink = view.url;
console.log("Board view:", viewLink);
// Open it for the engineer, so the link need not be copied. `--no-open` or WAR_ROOM_OPEN=0 turns this off.
if (wantsBrowser(process.argv, process.env) && !openInBrowser(viewLink)) {
  console.log("Could not open a browser. Open the link above.");
}

// Registered before the agents start, so Ctrl+C cleans up at any moment.
process.once("SIGINT", async () => {
  console.log("\nCtrl+C detected. Cleaning up...");
  await view.close();
  await current.client.close(); // ends the board-mcp child process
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

/** Why a check of the cluster ended before any agent started. `exitCode` 0 means there was nothing to do. */
class Stopped extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** One check of the cluster, from Triage to the Reviewer, onto the board as it is now. */
async function investigate(): Promise<void> {
  // The version and the nodes are for the header. Whatever cannot be read is explained there, and the run goes on.
  void getClusterInfo({ context }).then((cluster) => update({ cluster }));

  // Every namespace that is not a system one is scanned, one after another, onto the same board.
  const namespaces = await listNamespaces({ context }).catch((error: Error) => {
    throw new Stopped(error.message, 1);
  });
  if (namespaces.length === 0) {
    throw new Stopped(`No namespaces to scan in context "${context}" (system namespaces are skipped).`, 0);
  }

  // Triage reads the pods through the same tool a model would use, so each namespace is checked the same way.
  console.log(`triage is scanning ${namespaces.length} namespace(s) in context "${context}": ${namespaces.join(", ")}`);
  const scans = await scanNamespaces({
    board,
    namespaces,
    listPods: async (namespace) => JSON.parse(String(await listPodsTool({ context }).invoke({ namespace }))),
    listUnmatched: async (namespace) => {
      const { services, pods } = await readServices(namespace, { context });
      return unmatchedServices(services, pods);
    },
  });
  for (const { namespace, pods, unhealthy, error } of scans) {
    console.log(
      error ? `  ${namespace}: could not be scanned: ${error}` : `  ${namespace}: ${pods} pods, ${unhealthy} unhealthy`,
    );
  }
  update({ scans, status: "investigating" });
  if (scans.every((scan) => scan.error)) {
    throw new Stopped("Triage could not scan any namespace, so there is nothing to investigate.", 1);
  }

  // The image, CPU and memory of each unhealthy pod, for the page. Read now, so a saved run has them too.
  const unhealthyPods = buildPodViews(await board.listAllTasks(), []);
  update({
    workloads: await collectPodSpecs(unhealthyPods, (namespace, name) => readWorkload(namespace, name, { context })),
  });

  // When each pod started. A namespace that cannot be read again shows no uptime, and the run goes on.
  const starts = await Promise.all(
    namespaces.map((namespace) =>
      readPodList(namespace, { context }).then(
        (list) => startTimes(namespace, list),
        () => ({}),
      ),
    ),
  );
  update({ podStarts: Object.assign({}, ...starts) });

  // What differs between the model agents (see roster.ts). Everything else (claim, run, retry, check) is the same for all.
  // Throws when BRAVE_API_KEY is missing, before any agent starts.
  const agents = createWorkers({ context, skills, apiKey: process.env.BRAVE_API_KEY ?? "" });

  // The tasks being worked on right now, for the page.
  const running = new Set<string>();

  for (const { name: agent, systemPrompt, tools: buildTools } of agents) {
    // Stop lets the tasks that are running finish: nothing new starts after it.
    if (view.current().stopRequested) break;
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
    // One agent at a time, because each depends on what the ones before it posted. Its own tasks do not, so a few run at once.
    update({ agent });
    await runWithLimit(await board.listOpenTasks(agent), parallel, async (task) => {
      if (view.current().stopRequested) return;
      const claimRes: boolean = await board.claimTask(agent, task.id);
      if (!claimRes) {
        return;
      }
      running.add(task.id);
      update({ taskIds: [...running] });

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
      running.delete(task.id);
      update({ taskIds: [...running] });
    });
  }

  update({ status: "finished", agent: undefined, taskIds: [] });
  console.log(`\n${formatBoard(await board.listAllTasks(), await board.listAllPosts())}`);
}

/** A new run on a new, empty board. The view stays, and so does the earlier run's file. */
async function rescan(): Promise<void> {
  console.log("\nRescanning...");
  try {
    const previous = current;
    current = await openBoard();
    swappable.replace(current.client);
    await previous.client.close();
    update({});
    await investigate();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    update({ status: "finished", agent: undefined, taskIds: [], error: message });
  }
}

await investigate().catch(async (error: unknown) => {
  if (!(error instanceof Stopped)) throw error;
  (error.exitCode === 0 ? console.log : console.error)(error.message);
  await view.close();
  await current.client.close();
  process.exit(error.exitCode);
});

// The evaluation starts the script with --exit-when-done: it needs the run to end, not to stay on the page.
if (process.argv.includes("--exit-when-done")) {
  await view.close();
  await current.client.close();
  process.exit(0);
}
// The view server keeps the script running, so the page stays readable after the agents are done.
console.log(`\nDone. The board view is still at ${viewLink} . Press Ctrl+C to stop.`);
