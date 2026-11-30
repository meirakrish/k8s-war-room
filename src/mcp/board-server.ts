// board-mcp: offers the board's operations as MCP tools. It only passes calls on; the rules live in the board.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Board } from "../board/types.ts";

export function createBoardServer(board: Board): McpServer {
  const server = new McpServer({ name: "board-mcp", version: "0.1.0" });

  // Every tool answers with its result as JSON text. A board method that returns nothing answers "null".

  // The example tool: name, then what it is and what it accepts, then what it does.
  server.registerTool(
    "add_task",
    {
      description: "Creates an open task on the board for an agent, and returns the new task's id.",
      // checked before the function below runs; a call that does not match never reaches the board
      inputSchema: z.object({
        agent: z.string().min(1),
        description: z.string().min(1),
        forAgent: z.string().min(1),
      }),
    },
    async ({ agent, description, forAgent }) => {
      const id = await board.addTask(agent, description, forAgent);
      return { content: [{ type: "text", text: JSON.stringify(id) }] };
    },
  );

  server.registerTool(
    "list_all_tasks",
    {
      description: "Lists all tasks on the board",
    },
    async () => {
      const tasks = await board.listAllTasks();
      return { content: [{ type: "text", text: JSON.stringify(tasks) }] };
    },
  );

  server.registerTool(
    "list_open_tasks",
    {
      description: "Lists all open tasks on the board for a specific agent",
      inputSchema: z.object({
        agent: z.string().min(1),
      }),
    },
    async ({ agent }) => {
      const tasks = await board.listOpenTasks(agent);
      return { content: [{ type: "text", text: JSON.stringify(tasks) }] };
    },
  );

  server.registerTool(
    "claim_task",
    {
      description: "Claims a task on the board",
      inputSchema: z.object({
        agent: z.string().min(1),
        taskId: z.string().min(1),
      }),
    },
    async ({ agent, taskId }) => {
      const res = await board.claimTask(agent, taskId);
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    },
  );

  server.registerTool(
    "complete_task",
    {
      description: "Updates task status to complete",
      inputSchema: z.object({
        agent: z.string().min(1),
        taskId: z.string().min(1),
      }),
    },
    async ({ agent, taskId }) => {
      const res = await board.completeTask(agent, taskId);
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    },
  );

  server.registerTool(
    "add_post",
    {
      description:
        "Adds a post to the board: a finding, a hypothesis or a decision, linked to a task if taskId is given.",
      inputSchema: z.object({
        agent: z.string().min(1),
        type: z.enum(["finding", "hypothesis", "decision"]),
        text: z.string().min(1),
        evidence: z.string().min(1),
        taskId: z.string().min(1).optional(),
      }),
    },
    async ({ agent, type, text, evidence, taskId }) => {
      await board.addPost(agent, type, text, evidence, taskId);
      return { content: [{ type: "text", text: JSON.stringify(null) }] };
    },
  );

  server.registerTool(
    "list_task_posts",
    {
      description: "Lists the posts of one task, oldest first.",
      inputSchema: z.object({
        taskId: z.string().min(1),
      }),
    },
    async ({ taskId }) => {
      const posts = await board.listTaskPosts(taskId);
      return { content: [{ type: "text", text: JSON.stringify(posts) }] };
    },
  );

  server.registerTool(
    "list_all_posts",
    {
      description: "Lists every post on the board, oldest first.",
    },
    async () => {
      const posts = await board.listAllPosts();
      return { content: [{ type: "text", text: JSON.stringify(posts) }] };
    },
  );

  return server;
}
