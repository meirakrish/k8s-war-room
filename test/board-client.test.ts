// What is special about the MCP board. The board's own rules are tested for it in board.test.ts.
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it } from "vitest";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { PostType } from "../src/board/types.ts";
import { createMcpBoard } from "../src/mcp/board-client.ts";
import { createBoardServer } from "../src/mcp/board-server.ts";

async function connected() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const behind = createMemoryBoard(); // the board inside the server
  await createBoardServer(behind).connect(serverSide);
  return { board: await createMcpBoard(clientSide), behind };
}

describe("createMcpBoard", () => {
  it("works through the server: a task added by the client is on the server's board", async () => {
    const { board, behind } = await connected();

    const id = await board.addTask("triage", "check the logs", "logs");

    expect((await behind.listAllTasks()).map((t) => t.id)).toEqual([id]);
    await board.close();
  });

  it("throws, with the server's reason, when the server refuses a call", async () => {
    const { board, behind } = await connected();

    await expect(board.addTask("triage", "", "logs")).rejects.toThrow(/description/);
    await expect(board.addPost("logs", "banana" as PostType, "text", "evidence")).rejects.toThrow(/type/);

    expect(await behind.listAllTasks()).toEqual([]);
    await board.close();
  });

  it("cannot be used after close()", async () => {
    const { board } = await connected();

    await board.close();

    await expect(board.listAllTasks()).rejects.toThrow();
  });

  it("starts board-main.ts as a child process, and one connection sees one board", async () => {
    const entry = new URL("../src/mcp/board-main.ts", import.meta.url).pathname;
    const board = await createMcpBoard(
      new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", entry] }),
    );

    const id = await board.addTask("triage", "check the logs", "logs");

    expect(await board.claimTask("logs", id)).toBe(true);
    expect(await board.listAllTasks()).toMatchObject([{ id, status: "inProgress" }]);
    await board.close();
  });
});
