import type { Board, Task } from "../board/types.ts";
import { lookupQuery } from "../web/lookup.ts";

// Triage writes "Namespace: shop, Pod: <name>, phase: ..." and a pod name has no commas.
const POD = /Pod: ([^,\s]+)/;

/**
 * After a task is closed, puts a task for the web agent on the board if the finding quotes an error worth searching
 * for (see lookupQuery). The description names the pod, so the board shows the lookup with the pod it is about.
 * Returns the new task's id, or undefined when there is nothing to look up or the pod already has a lookup.
 */
export const createLookupTask = async (board: Board, task: Task): Promise<string | undefined> => {
  if (task.status !== "closed") {
    return undefined;
  }

  const finding = (await board.listTaskPosts(task.id)).findLast((p) => p.type === "finding");
  if (!finding) {
    return undefined;
  }

  const query = lookupQuery(task.description, finding.evidence);
  const pod = POD.exec(task.description)?.[1];
  // Without a pod name the lookup could not be shown with its pod, or checked for duplicates.
  if (!query || !pod) {
    return undefined;
  }

  const existing = (await board.listAllTasks()).some((t) => t.forAgent === "web" && t.description.includes(pod));
  if (existing) {
    return undefined;
  }

  const description = `Pod: ${pod}\nSearch the web for an explanation of this error: ${query}`;
  return board.addTask("lookup", description, "web");
};
