import { describe, expect, it } from "vitest";
import { createMemoryBoard } from "../src/board/memory.ts";
import { addPostTool, createTaskTool } from "../src/board/tools.ts";

const task = { description: "read the logs of pod checkout-1 in namespace shop", forAgent: "logs" };
const post = { type: "finding", text: "the app has no database URL", evidence: "FATAL: DATABASE_URL is not set" };

describe("create_task tool", () => {
  it("has the name create_task and a real description", () => {
    const tool = createTaskTool({ board: createMemoryBoard(), agent: "triage" });

    expect(tool.name).toBe("create_task");
    expect(tool.description.length).toBeGreaterThan(40);
  });

  it("adds an open task, with the author taken from the code, and returns its id", async () => {
    const board = createMemoryBoard();

    const reply = String(await createTaskTool({ board, agent: "triage" }).invoke(task));

    const [created] = await board.listAllTasks();
    expect(created).toMatchObject({ ...task, author: "triage", status: "open" });
    expect(reply).toContain(created!.id);
  });

  it("ignores an author sent by the model", async () => {
    const board = createMemoryBoard();

    await createTaskTool({ board, agent: "triage" }).invoke({ ...task, agent: "logs", author: "logs" });

    expect((await board.listAllTasks())[0]?.author).toBe("triage");
  });

  it.each([
    ["an unknown agent", { ...task, forAgent: "log-agent" }],
    ["an empty description", { ...task, description: "" }],
    ["a huge description", { ...task, description: "x".repeat(5000) }],
    ["no description", { forAgent: "logs" }],
  ])("rejects %s and adds nothing", async (_why, input) => {
    const board = createMemoryBoard();

    await expect(createTaskTool({ board, agent: "triage" }).invoke(input)).rejects.toThrow();
    expect(await board.listAllTasks()).toEqual([]);
  });
});

describe("add_post tool", () => {
  it("has the name add_post and a real description", () => {
    const tool = addPostTool({ board: createMemoryBoard(), agent: "logs" });

    expect(tool.name).toBe("add_post");
    expect(tool.description.length).toBeGreaterThan(40);
  });

  it("adds a post with the author and the task id taken from the code, and confirms it", async () => {
    const board = createMemoryBoard();

    const reply = String(await addPostTool({ board, agent: "logs", taskId: "t-1" }).invoke(post));

    expect(await board.listAllPosts()).toEqual([{ ...post, author: "logs", taskId: "t-1" }]);
    expect(reply).toMatch(/added/i); // a real confirmation, not an empty or "undefined" reply
  });

  it("without a task id, the post belongs to no task", async () => {
    const board = createMemoryBoard();

    await addPostTool({ board, agent: "triage" }).invoke(post);

    expect((await board.listAllPosts())[0]?.taskId).toBeUndefined();
  });

  it("ignores an author and a task id sent by the model", async () => {
    const board = createMemoryBoard();

    await addPostTool({ board, agent: "logs", taskId: "t-1" }).invoke({ ...post, agent: "triage", taskId: "t-999" });

    expect((await board.listAllPosts())[0]).toMatchObject({ author: "logs", taskId: "t-1" });
  });

  it.each([
    ["an unknown type", { ...post, type: "guess" }],
    ["an empty text", { ...post, text: "" }],
    ["empty evidence", { ...post, evidence: "" }],
    ["a huge text", { ...post, text: "x".repeat(5000) }],
    ["huge evidence", { ...post, evidence: "x".repeat(5000) }],
  ])("rejects %s and adds nothing", async (_why, input) => {
    const board = createMemoryBoard();

    await expect(addPostTool({ board, agent: "logs" }).invoke(input)).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);
  });
});
