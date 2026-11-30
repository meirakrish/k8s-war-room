// A Board that keeps nothing itself: every method calls a tool on board-mcp.
import { Client, type Transport } from "@modelcontextprotocol/client";
import type { Board, Post, Task } from "../board/types.ts";

export async function createMcpBoard(transport: Transport): Promise<Board & { close(): Promise<void> }> {
  // 1. Once, when the board is created: connect to the server.
  const client = new Client({ name: "war-room", version: "0.1.0" });
  await client.connect(transport);

  // 2. The helper every method uses: call a tool by name, and turn its JSON text back into a value.
  async function call(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const result = await client.callTool({ name, arguments: args });
    const [first] = result.content as { type: "text"; text: string }[];
    const text = first?.text ?? "";
    // A refused call does not throw by itself, and its text is the reason, not a result.
    if (result.isError) {
      throw new Error(`board-mcp refused ${name}: ${text}`);
    }
    return JSON.parse(text);
  }

  // 3. One method per Board operation, each naming its tool. The caller cannot tell this from the memory board.
  return {
    addTask: async (agent, description, forAgent) =>
      (await call("add_task", { agent, description, forAgent })) as string,
    listAllTasks: async () => (await call("list_all_tasks")) as Task[],
    listOpenTasks: async (agent) => (await call("list_open_tasks", { agent })) as Task[],
    claimTask: async (agent, taskId) => (await call("claim_task", { agent, taskId })) as boolean,
    completeTask: async (agent, taskId) => (await call("complete_task", { agent, taskId })) as boolean,
    addPost: async (agent, type, text, evidence, taskId) => {
      await call("add_post", { agent, type, text, evidence, taskId });
    },
    listTaskPosts: async (taskId) => (await call("list_task_posts", { taskId })) as Post[],
    listAllPosts: async () => (await call("list_all_posts")) as Post[],
    close: () => client.close(),
  };
}
