// A board that can be replaced while others hold on to it. The view server is given one once, and a rescan puts a new,
// empty board behind it.
import type { Board } from "./types.ts";

export function createSwappableBoard(first: Board): { board: Board; replace(next: Board): void } {
  let current = first;
  const board: Board = {
    get readOnly() {
      return current.readOnly ?? false;
    },
    listOpenTasks: (agent) => current.listOpenTasks(agent),
    listAllTasks: () => current.listAllTasks(),
    addTask: (agent, description, forAgent) => current.addTask(agent, description, forAgent),
    claimTask: (agent, taskId) => current.claimTask(agent, taskId),
    completeTask: (agent, taskId) => current.completeTask(agent, taskId),
    addPost: (agent, type, text, evidence, taskId) => current.addPost(agent, type, text, evidence, taskId),
    listTaskPosts: (taskId) => current.listTaskPosts(taskId),
    listAllPosts: () => current.listAllPosts(),
  };
  return {
    board,
    replace: (next) => {
      current = next;
    },
  };
}
