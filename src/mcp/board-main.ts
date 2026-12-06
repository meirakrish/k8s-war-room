// Starts board-mcp over stdio. The war-room script runs this file as a child process.
// Standard output carries the MCP messages: log with console.error only, never console.log.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createMemoryBoard } from "../board/memory.ts";
import { createSqliteBoard } from "../board/sqlite.ts";
import { createBoardServer } from "./board-server.ts";

// With a file as its argument the board is kept there, so the run survives. Without one it lives only in memory.
const file = process.argv[2];
const board = file ? createSqliteBoard(file) : createMemoryBoard();

serveStdio(() => {
  const server = createBoardServer(board);
  return server;
});
