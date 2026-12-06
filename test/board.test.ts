import { InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryBoard } from "../src/board/memory.ts";
import { createSqliteBoard } from "../src/board/sqlite.ts";
import type { Board } from "../src/board/types.ts";
import { createMcpBoard } from "../src/mcp/board-client.ts";
import { createBoardServer } from "../src/mcp/board-server.ts";

// Every test below runs once for each implementation of Board: the rules must be the same for all of them.
const closers: (() => Promise<void>)[] = [];

const implementations: Record<string, () => Promise<Board>> = {
  "memory board": async () => createMemoryBoard(),
  // the same rules, kept in SQLite (in memory here: the file-per-run tests are in sqlite-board.test.ts)
  "SQLite board": async () => {
    const board = createSqliteBoard(":memory:");
    closers.push(async () => board.close());
    return board;
  },
  // the client talking to a real board-mcp server, both in this process
  "MCP board": async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createBoardServer(createMemoryBoard()).connect(serverSide);
    const board = await createMcpBoard(clientSide);
    closers.push(() => board.close());
    return board;
  },
};

/** Makes a fresh, empty board of the implementation under test. */
let makeBoard: () => Promise<Board>;

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** A fresh board with one open task from triage for the logs agent. */
async function boardWithOneTask() {
  const board = await makeBoard();
  const id = await board.addTask("triage", "check the logs of checkout", "logs");
  return { board, id };
}

describe.each(Object.keys(implementations))("%s", (name) => {
  beforeEach(() => {
    makeBoard = implementations[name]!;
  });

  describe("tasks", () => {
    it("a new board is empty", async () => {
      const board = await makeBoard();

      expect(await board.listAllTasks()).toEqual([]);
      expect(await board.listAllPosts()).toEqual([]);
    });

    it("a new task is open, unclaimed, and keeps who created it and who it is for", async () => {
      const { board, id } = await boardWithOneTask();

      const [task] = await board.listAllTasks();

      expect(task).toMatchObject({
        id,
        status: "open",
        description: "check the logs of checkout",
        author: "triage",
        forAgent: "logs",
      });
      expect(task?.claimedBy).toBeUndefined();
    });

    it("every task gets its own id", async () => {
      const board = await makeBoard();

      const first = await board.addTask("triage", "a", "logs");
      const second = await board.addTask("triage", "b", "logs");

      expect(first).not.toBe(second);
    });

    it("lists only the open tasks that are for that agent", async () => {
      const board = await makeBoard();
      const forLogs = await board.addTask("triage", "logs of checkout", "logs");
      await board.addTask("triage", "events of payments", "events");
      const taken = await board.addTask("triage", "logs of recommender", "logs");
      await board.claimTask("logs", taken);

      const open = await board.listOpenTasks("logs");

      expect(open.map((t) => t.id)).toEqual([forLogs]);
    });
  });

  describe("claimTask", () => {
    it("claims an open task: it is in progress and remembers who took it", async () => {
      const { board, id } = await boardWithOneTask();

      expect(await board.claimTask("logs", id)).toBe(true);
      expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress", claimedBy: "logs" });
    });

    it("refuses a second claim on the same task", async () => {
      const { board, id } = await boardWithOneTask();
      await board.claimTask("logs", id);

      expect(await board.claimTask("logs", id)).toBe(false);
    });

    it("gives the task to only one of two claims made at the same moment", async () => {
      const { board, id } = await boardWithOneTask();

      const results = await Promise.all([board.claimTask("logs", id), board.claimTask("logs", id)]);

      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it("refuses an agent the task is not for, and leaves the task open", async () => {
      const { board, id } = await boardWithOneTask();

      expect(await board.claimTask("events", id)).toBe(false);
      expect((await board.listAllTasks())[0]).toMatchObject({ status: "open" });
    });

    it("returns false for an unknown id", async () => {
      const { board } = await boardWithOneTask();

      expect(await board.claimTask("logs", "no-such-task")).toBe(false);
    });
  });

  describe("completeTask", () => {
    it("lets the claimer complete its task", async () => {
      const { board, id } = await boardWithOneTask();
      await board.claimTask("logs", id);

      expect(await board.completeTask("logs", id)).toBe(true);
      expect((await board.listAllTasks())[0]).toMatchObject({ status: "closed", claimedBy: "logs" });
    });

    it("refuses anyone but the claimer", async () => {
      const { board, id } = await boardWithOneTask();
      await board.claimTask("logs", id);

      expect(await board.completeTask("triage", id)).toBe(false);
      expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress" });
    });

    it("refuses a task nobody claimed, a second completion, and an unknown id", async () => {
      const { board, id } = await boardWithOneTask();
      expect(await board.completeTask("logs", id)).toBe(false);

      await board.claimTask("logs", id);
      await board.completeTask("logs", id);

      expect(await board.completeTask("logs", id)).toBe(false);
      expect(await board.completeTask("logs", "no-such-task")).toBe(false);
    });

    it("a closed task cannot be claimed again", async () => {
      const { board, id } = await boardWithOneTask();
      await board.claimTask("logs", id);
      await board.completeTask("logs", id);

      expect(await board.claimTask("logs", id)).toBe(false);
    });
  });

  describe("posts", () => {
    it("keeps every field of a post", async () => {
      const { board, id } = await boardWithOneTask();

      await board.addPost("logs", "finding", "the app has no database URL", "FATAL: DATABASE_URL is not set", id);

      expect(await board.listAllPosts()).toEqual([
        {
          author: "logs",
          type: "finding",
          text: "the app has no database URL",
          evidence: "FATAL: DATABASE_URL is not set",
          taskId: id,
        },
      ]);
    });

    it("accepts a post that belongs to no task", async () => {
      const board = await makeBoard();

      await board.addPost("triage", "decision", "three pods need a look", "list_pods");

      const [post] = await board.listAllPosts();
      expect(post?.taskId).toBeUndefined();
    });

    it("lists the posts of one task, in the order they were added", async () => {
      const { board, id } = await boardWithOneTask();
      await board.addPost("logs", "finding", "first", "e1", id);
      await board.addPost("triage", "decision", "not about a task", "e2");
      await board.addPost("logs", "hypothesis", "second", "e3", id);

      const posts = await board.listTaskPosts(id);

      expect(posts.map((p) => p.text)).toEqual(["first", "second"]);
    });
  });

  // Agents must change the board only through its operations.
  describe("what the board returns is a copy", () => {
    it("changing a returned task does not change the board", async () => {
      const { board } = await boardWithOneTask();

      const [task] = await board.listAllTasks();
      task!.status = "closed";
      const [open] = await board.listOpenTasks("logs");
      open!.forAgent = "events";

      expect((await board.listAllTasks())[0]).toMatchObject({ status: "open", forAgent: "logs" });
    });

    it("changing a returned post or list does not change the board", async () => {
      const { board, id } = await boardWithOneTask();
      await board.addPost("logs", "finding", "original", "e", id);

      const all = await board.listAllPosts();
      all[0]!.text = "changed";
      all.push({ author: "x", type: "finding", text: "extra", evidence: "e" });
      (await board.listTaskPosts(id))[0]!.evidence = "changed";

      const posts = await board.listAllPosts();
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ text: "original", evidence: "e" });
    });
  });
});
