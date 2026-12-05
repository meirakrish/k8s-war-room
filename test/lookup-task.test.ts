import { describe, expect, it } from "vitest";
import { createLookupTask, lookupTaskDescription } from "../src/agents/lookup.ts";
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

// A lookup is one per pod, and a pod is its namespace and its name together.
describe("createLookupTask across namespaces", () => {
  const podTaskIn = (namespace: string, pod: string) =>
    `Namespace: ${namespace}, Pod: ${pod}, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 4`;

  /** Finishes a crashed-pod task the way the Logs agent would, then asks for its lookup. */
  async function lookupFor(board: Board, namespace: string, pod: string) {
    const task = await finished(board, podTaskIn(namespace, pod), gatewayEvidence);
    return createLookupTask(board, task);
  }

  it("names the namespace and the pod in the lookup task", async () => {
    const board = createMemoryBoard();
    await lookupFor(board, "billing", "ledger-5d4c8b7f9-abcde");

    const [web] = await webTasks(board);
    expect(web!.description).toContain("Namespace: billing, Pod: ledger-5d4c8b7f9-abcde");
  });

  it("makes one lookup for each namespace when the same pod name is in two of them", async () => {
    const board = createMemoryBoard();

    const blue = await lookupFor(board, "blue", "web-6d4cf56db6-xk2lq");
    const green = await lookupFor(board, "green", "web-6d4cf56db6-xk2lq");

    expect(blue).toBeTypeOf("string");
    expect(green).toBeTypeOf("string");
    const tasks = await webTasks(board);
    expect(tasks).toHaveLength(2);
    expect(tasks.map((t) => t.description.match(/Namespace: ([\w-]+),/)?.[1]).sort()).toEqual(["blue", "green"]);
  });

  it("makes only one lookup for the same pod in the same namespace", async () => {
    const board = createMemoryBoard();

    const first = await lookupFor(board, "billing", "ledger-5d4c8b7f9-abcde");
    const second = await lookupFor(board, "billing", "ledger-5d4c8b7f9-abcde");

    expect(first).toBeTypeOf("string");
    expect(second).toBeUndefined();
    expect(await webTasks(board)).toHaveLength(1);
  });

  it("does not take a pod whose name starts the same for the same pod", async () => {
    const board = createMemoryBoard();

    await lookupFor(board, "billing", "api-5d4c8b7f9-abcde");
    const longer = await lookupFor(board, "billing", "api-5d4c8b7f9-abcdef");

    expect(longer).toBeTypeOf("string");
    expect(await webTasks(board)).toHaveLength(2);
  });

  it("does not take a namespace whose name starts the same for the same namespace", async () => {
    const board = createMemoryBoard();

    await lookupFor(board, "shop", "web-6d4cf56db6-xk2lq");
    const other = await lookupFor(board, "shop-2", "web-6d4cf56db6-xk2lq");

    expect(other).toBeTypeOf("string");
    expect(await webTasks(board)).toHaveLength(2);
  });

  it("is not stopped by a web task for another pod that mentions this pod's name in its query", async () => {
    const board = createMemoryBoard();
    await board.addTask(
      "lookup",
      lookupTaskDescription("billing", "other-5d4c8b7f9-zzzzz", "error from ledger-5d4c8b7f9-abcde"),
      "web",
    );

    expect(await lookupFor(board, "billing", "ledger-5d4c8b7f9-abcde")).toBeTypeOf("string");
  });

  it("makes no lookup for a task that does not say its namespace", async () => {
    const board = createMemoryBoard();
    const task = await finished(
      board,
      "Pod: ledger-5d4c8b7f9-abcde, phase: Running, last reason: Error",
      gatewayEvidence,
    );

    expect(await createLookupTask(board, task)).toBeUndefined();
    expect(await webTasks(board)).toHaveLength(0);
  });
});

describe("createLookupTask: names internal to the cluster", () => {
  it("does not write the service name or the port into the lookup task", async () => {
    const board = createMemoryBoard();
    const description =
      "Namespace: billing, Pod: ledger-6cdbbf88d5-zp9fq, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 6";
    const evidence = `reason CrashLoopBackOff, exit code 1, restart count 6, last log line "ERROR: could not connect to ledger-db:5432: connection refused"`;
    const task = await finished(board, description, evidence);

    await createLookupTask(board, task);

    const [web] = await webTasks(board);
    expect(web!.description).toContain("connection refused");
    expect(web!.description).not.toMatch(/ledger-db|5432/);
  });
});
