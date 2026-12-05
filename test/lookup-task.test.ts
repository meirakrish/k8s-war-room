import { describe, expect, it } from "vitest";
import { createLookupTask } from "../src/agents/lookup.ts";
import { WORKER_NAMES } from "../src/agents/workers.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { Board, Task } from "../src/board/types.ts";

const gatewayTask =
  "Namespace: shop, Pod: gateway-7fcb7889-cw562, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 4";
const gatewayEvidence = `reason CrashLoopBackOff, exit code 1, restart count 4, last log line "nginx: [emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)"`;

const oomTask =
  "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 10";
const oomEvidence = `reason CrashLoopBackOff, last reason OOMKilled, exit code 137, restart count 10, last log line "loading model..."`;

/** Puts a task on the board the way the real run does: Triage creates it, an agent claims it. Returns it as it is now. */
async function claimed(board: Board, description: string, agent = "logs"): Promise<Task> {
  const id = await board.addTask("triage", description, agent);
  await board.claimTask(agent, id);
  return (await board.listAllTasks()).find((t) => t.id === id)!;
}

/** The same, then the agent submits its finding and the task closes. */
async function finished(board: Board, description: string, evidence: string, agent = "logs"): Promise<Task> {
  const task = await claimed(board, description, agent);
  await board.addPost(agent, "finding", "Cause: whatever the log said\nNot visible: the spec", evidence, task.id);
  await board.completeTask(agent, task.id);
  return (await board.listAllTasks()).find((t) => t.id === task.id)!;
}

const webTasks = async (board: Board) => (await board.listAllTasks()).filter((t) => t.forAgent === "web");

describe("createLookupTask", () => {
  it("creates one open task for the web agent after a finding that quotes an application error", async () => {
    const board = createMemoryBoard();
    const task = await finished(board, gatewayTask, gatewayEvidence);

    const id = await createLookupTask(board, task);

    const [web, ...others] = await webTasks(board);
    expect(others).toHaveLength(0);
    expect(web!.id).toBe(id);
    expect(web!.status).toBe("open");
    expect(web!.claimedBy).toBeUndefined();
  });

  it("is written by `lookup`, not by triage", async () => {
    const board = createMemoryBoard();
    await createLookupTask(board, await finished(board, gatewayTask, gatewayEvidence));
    expect((await webTasks(board))[0]!.author).toBe("lookup");
  });

  it("puts the error text to search for in the description", async () => {
    const board = createMemoryBoard();
    await createLookupTask(board, await finished(board, gatewayTask, gatewayEvidence));
    const description = (await webTasks(board))[0]!.description;
    expect(description).toContain("mkdir()");
    expect(description).toContain("(13: Permission denied)");
  });

  it("puts the pod name in the description, so the board shows it with the pod", async () => {
    const board = createMemoryBoard();
    await createLookupTask(board, await finished(board, gatewayTask, gatewayEvidence));
    expect((await webTasks(board))[0]!.description).toContain("gateway-7fcb7889-cw562");
  });

  it("returns the id of the task it created", async () => {
    const board = createMemoryBoard();
    const id = await createLookupTask(board, await finished(board, gatewayTask, gatewayEvidence));
    expect(id).toBeTypeOf("string");
    expect((await board.listOpenTasks("web")).map((t) => t.id)).toEqual([id]);
  });

  it("creates nothing for an OOMKilled finding, and returns undefined", async () => {
    const board = createMemoryBoard();
    const id = await createLookupTask(board, await finished(board, oomTask, oomEvidence));
    expect(id).toBeUndefined();
    expect(await webTasks(board)).toHaveLength(0);
  });

  it("creates nothing when the logs could not be read", async () => {
    const board = createMemoryBoard();
    const evidence = `reason CrashLoopBackOff, exit code 1, restart count 4, logs could not be read ("unable to retrieve container logs")`;
    expect(await createLookupTask(board, await finished(board, gatewayTask, evidence))).toBeUndefined();
    expect(await webTasks(board)).toHaveLength(0);
  });

  it("creates nothing for a task that has no finding yet", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, gatewayTask);
    expect(await createLookupTask(board, task)).toBeUndefined();
    expect(await webTasks(board)).toHaveLength(0);
  });

  it("creates nothing for a task that is still open", async () => {
    const board = createMemoryBoard();
    const id = await board.addTask("triage", gatewayTask, "logs");
    const task = (await board.listAllTasks()).find((t) => t.id === id)!;
    expect(await createLookupTask(board, task)).toBeUndefined();
    expect(await webTasks(board)).toHaveLength(0);
  });

  it("uses the finding of this task, not another pod's", async () => {
    const board = createMemoryBoard();
    await finished(board, oomTask, oomEvidence); // another pod, finished first
    const gateway = await finished(board, gatewayTask, gatewayEvidence);

    await createLookupTask(board, gateway);

    const [web, ...others] = await webTasks(board);
    expect(others).toHaveLength(0);
    expect(web!.description).toContain("gateway-");
    expect(web!.description).not.toContain("recommender-");
  });

  it("does not create a second task when it is called again for the same task", async () => {
    const board = createMemoryBoard();
    const task = await finished(board, gatewayTask, gatewayEvidence);
    const first = await createLookupTask(board, task);
    const second = await createLookupTask(board, task);
    expect(second).toBeUndefined();
    expect((await webTasks(board)).map((t) => t.id)).toEqual([first]);
  });
});

describe("WORKER_NAMES", () => {
  it("includes web, so a task can be for the web agent", () => {
    expect(WORKER_NAMES).toContain("web");
  });
});
