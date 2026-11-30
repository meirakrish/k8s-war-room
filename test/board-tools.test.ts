import { describe, expect, it } from "vitest";
import { createMemoryBoard } from "../src/board/memory.ts";
import { addPostTool, createTaskTool, submitFindingTool } from "../src/board/tools.ts";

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

  it.each(["logs", "events"])("accepts a task for the %s agent", async (forAgent) => {
    const board = createMemoryBoard();

    await createTaskTool({ board, agent: "triage" }).invoke({ ...task, forAgent });

    expect(await board.listOpenTasks(forAgent)).toHaveLength(1);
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

describe("submit_finding tool", () => {
  const result = {
    cause: "the app has no database URL",
    evidence: 'exit code 1, last log line "FATAL: DATABASE_URL is not set"',
    notVisible: "the pod's environment is not visible",
  };

  /** A board with one task already claimed by logs, and the tool bound to it. */
  async function claimedTask() {
    const board = createMemoryBoard();
    const taskId = await board.addTask("triage", task.description, "logs");
    await board.claimTask("logs", taskId);
    return { board, taskId, tool: submitFindingTool({ board, agent: "logs", taskId }) };
  }

  it("posts one finding for the task and completes it", async () => {
    const { board, taskId, tool } = await claimedTask();

    await tool.invoke(result);

    expect((await board.listAllTasks())[0]).toMatchObject({ status: "closed" });
    expect(await board.listAllPosts()).toEqual([
      {
        author: "logs",
        type: "finding",
        taskId,
        text: `Cause: ${result.cause}\nNot visible: ${result.notVisible}`,
        evidence: result.evidence,
      },
    ]);
  });

  it("refuses a second result for the same task", async () => {
    const { board, tool } = await claimedTask();
    await tool.invoke(result);

    await expect(tool.invoke(result)).rejects.toThrow(/already/);
    expect(await board.listAllPosts()).toHaveLength(1);
  });

  it("refuses an agent that did not claim the task, and posts nothing", async () => {
    const { board, taskId } = await claimedTask();

    await expect(submitFindingTool({ board, agent: "events", taskId }).invoke(result)).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);
    expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress" });
  });

  it.each(["cause", "evidence", "notVisible"] as const)(
    "rejects a result without %s: the task stays in progress",
    async (field) => {
      const { board, tool } = await claimedTask();
      const { [field]: _left, ...incomplete } = result;

      await expect(tool.invoke(incomplete)).rejects.toThrow();
      await expect(tool.invoke({ ...result, [field]: "" })).rejects.toThrow();
      expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress" });
      expect(await board.listAllPosts()).toEqual([]);
    },
  );
});
