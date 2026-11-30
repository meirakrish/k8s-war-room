// Starts board-mcp over stdio. The war-room script runs this file as a child process.
// Standard output carries the MCP messages: log with console.error only, never console.log.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createMemoryBoard } from "../board/memory.ts";
import { createBoardServer } from "./board-server.ts";

const board = createMemoryBoard();

serveStdio(() => {
  const server = createBoardServer(board);
  return server;
});
