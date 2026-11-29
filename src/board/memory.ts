import type { Board, Task, Post, PostType } from "./types.ts";

const quickId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;

export const createMemoryBoard = (): Board => {
  const tasks: Record<string, Task> = {};
  const posts: Post[] = [];

  return {
    async listAllTasks(): Promise<Task[]> {
      return Object.values(tasks).map((t) => structuredClone(t));
    },

    async listOpenTasks(agent: string): Promise<Task[]> {
      return Object.values(tasks)
        .filter((t) => t.forAgent === agent && t.status === "open")
        .map((t) => structuredClone(t));
    },

    async completeTask(agent: string, taskId: string): Promise<boolean> {
      if (tasks[taskId] && tasks[taskId].claimedBy === agent && tasks[taskId].status === "inProgress") {
        tasks[taskId].status = "closed";
        return true;
      }

      return false;
    },

    async addTask(agent: string, description: string, forAgent: string): Promise<string> {
      const taskId = quickId();
      tasks[taskId] = {
        id: taskId,
        status: "open",
        description,
        author: agent,
        forAgent,
      };

      return taskId;
    },

    async claimTask(agent: string, taskId: string): Promise<boolean> {
      if (
        tasks[taskId] &&
        typeof tasks[taskId].claimedBy === "undefined" &&
        tasks[taskId].status === "open" &&
        tasks[taskId].forAgent === agent
      ) {
        tasks[taskId].claimedBy = agent;
        tasks[taskId].status = "inProgress";
        return true;
      }

      return false;
    },

    async listAllPosts(): Promise<Post[]> {
      return posts.map((p) => structuredClone(p));
    },

    async addPost(agent: string, type: PostType, text: string, evidence: string, taskId?: string): Promise<void> {
      posts.push({
        taskId,
        author: agent,
        text,
        evidence,
        type,
      });
    },

    async listTaskPosts(taskId: string): Promise<Post[]> {
      return posts.filter((p) => typeof p.taskId !== "undefined" && p.taskId === taskId).map((p) => structuredClone(p));
    },
  };
};
