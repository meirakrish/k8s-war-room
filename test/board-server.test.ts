import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { Board } from "../src/board/types.ts";
import { createBoardServer } from "../src/mcp/board-server.ts";

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

/** A client connected to a server in this process: no child process, and the test can look at the board directly. */
async function connect(board: Board = createMemoryBoard()) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createBoardServer(board).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  clients.push(client);
  return { client, board };
}

/** Calls a tool that must succeed, and returns the value in its JSON text. */
async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const result = await client.callTool({ name, arguments: args });
  const [first] = result.content as { type: string; text: string }[];
  expect(result.isError, first?.text).toBeFalsy();
  return JSON.parse(first!.text);
}

/** True if the call was refused, as an error result or as a thrown protocol error. */
async function refused(client: Client, name: string, args: Record<string, unknown>): Promise<boolean> {
  try {
    return (await client.callTool({ name, arguments: args })).isError === true;
  } catch {
    return true;
  }
}

const newTask = { agent: "triage", description: "check the logs of checkout", forAgent: "logs" };
const newPost = { agent: "logs", type: "finding", text: "no database URL", evidence: "FATAL: DATABASE_URL is not set" };

describe("board-mcp: the tools", () => {
  it("offers one tool per board operation, each with a description", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_post",
      "add_task",
      "claim_task",
      "complete_task",
      "list_all_posts",
      "list_all_tasks",
      "list_open_tasks",
      "list_task_posts",
    ]);
    for (const tool of tools) expect(tool.description?.length, tool.name).toBeGreaterThan(10);
  });
});

describe("board-mcp: tasks", () => {
  it("add_task puts the task on the board and returns its id; list_all_tasks shows it", async () => {
    const { client, board } = await connect();

    const id = await call(client, "add_task", newTask);

    const expected = { id, status: "open", author: "triage", forAgent: "logs", description: newTask.description };
    expect(await board.listAllTasks()).toEqual([expected]);
    expect(await call(client, "list_all_tasks")).toEqual([expected]);
  });

  it("list_open_tasks gives only the open tasks for that agent", async () => {
    const { client } = await connect();
    const id = await call(client, "add_task", newTask);
    await call(client, "add_task", { ...newTask, forAgent: "events" });

    const open = (await call(client, "list_open_tasks", { agent: "logs" })) as { id: string }[];

    expect(open.map((t) => t.id)).toEqual([id]);
  });

  it("claim_task and complete_task answer true or false, as the board does", async () => {
    const { client } = await connect();
    const taskId = await call(client, "add_task", newTask);

    expect(await call(client, "complete_task", { agent: "logs", taskId })).toBe(false); // not claimed yet
    expect(await call(client, "claim_task", { agent: "events", taskId })).toBe(false); // not for events
    expect(await call(client, "claim_task", { agent: "logs", taskId })).toBe(true);
    expect(await call(client, "claim_task", { agent: "logs", taskId })).toBe(false); // already claimed
    expect(await call(client, "complete_task", { agent: "logs", taskId })).toBe(true);
    expect(await call(client, "claim_task", { agent: "logs", taskId: "no-such-task" })).toBe(false);
  });
});

describe("board-mcp: posts", () => {
  it("add_post answers null; the posts can be listed, all or for one task", async () => {
    const { client } = await connect();
    const taskId = await call(client, "add_task", newTask);

    expect(await call(client, "add_post", { ...newPost, taskId })).toBeNull();
    expect(await call(client, "add_post", { ...newPost, text: "a general note" })).toBeNull();

    const { agent, ...fields } = newPost;
    expect(await call(client, "list_task_posts", { taskId })).toEqual([{ ...fields, author: agent, taskId }]);
    expect(await call(client, "list_all_posts")).toHaveLength(2);
  });
});

describe("board-mcp: bad input is refused and changes nothing", () => {
  it.each([
    ["add_task without a description", "add_task", { agent: "triage", forAgent: "logs" }],
    ["add_task with an empty description", "add_task", { ...newTask, description: "" }],
    ["add_task with an empty agent", "add_task", { ...newTask, agent: "" }],
    ["add_post with an unknown type", "add_post", { ...newPost, type: "banana" }],
    ["add_post with an empty text", "add_post", { ...newPost, text: "" }],
    ["add_post with empty evidence", "add_post", { ...newPost, evidence: "" }],
  ])("%s", async (_why, name, args) => {
    const { client, board } = await connect();
    // the tool must exist, or the call would be "refused" for the wrong reason
    expect((await client.listTools()).tools.map((t) => t.name)).toContain(name);

    expect(await refused(client, name, args)).toBe(true);
    expect(await board.listAllTasks()).toEqual([]);
    expect(await board.listAllPosts()).toEqual([]);
  });
});

describe("board-main: the real process over stdio", () => {
  it("starts, and keeps one board across calls", async () => {
    const client = new Client({ name: "test", version: "1.0.0" });
    const entry = new URL("../src/mcp/board-main.ts", import.meta.url).pathname;
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["--disable-warning=ExperimentalWarning", entry],
      }),
    );
    clients.push(client);

    const id = await call(client, "add_task", newTask);

    expect(await call(client, "list_all_tasks")).toMatchObject([{ id }]);
  });
});
