import type { Board, Task } from "../board/types.ts";
import { lookupQuery } from "../web/lookup.ts";

// Triage writes "Namespace: shop, Pod: <name>, phase: ..." and neither a namespace nor a pod name has a comma or a space.
const NAMESPACE = /Namespace: ([^,\s]+)/;
const POD = /Pod: ([^,\s]+)/;

// The text before the query in a lookup task. Both the writer and the reader of the description use it.
const QUERY_MARKER = "Search the web for an explanation of this error: ";

/** The text of a lookup task: the pod it is about, in the form Triage uses, then the error to search for. */
export const lookupTaskDescription = (namespace: string, pod: string, query: string): string =>
  `Namespace: ${namespace}, Pod: ${pod}\n${QUERY_MARKER}${query}`;

/**
 * The pod a task is about, read from the start of its description. A lookup task's query comes after the marker and
 * can say anything, so it is not looked at. A pod is its namespace and its name together: two namespaces can both
 * have a pod with the same name.
 */
const podOf = (description: string): { namespace: string; pod: string } | undefined => {
  const end = description.indexOf(QUERY_MARKER);
  const head = end === -1 ? description : description.slice(0, end);
  const namespace = NAMESPACE.exec(head)?.[1];
  const pod = POD.exec(head)?.[1];
  return namespace && pod ? { namespace, pod } : undefined;
};

/**
 * The error to search for, read back out of a lookup task. Everything after the first marker is the query, even if the
 * query contains the marker's words. Returns undefined for a task that is not a lookup, or has an empty query.
 */
export const queryFromLookupTask = (description: string): string | undefined => {
  const start = description.indexOf(QUERY_MARKER);
  if (start === -1) {
    return undefined;
  }
  return description.slice(start + QUERY_MARKER.length) || undefined;
};

/**
 * After a task is closed, puts a task for the web agent on the board if the finding quotes an error worth searching
 * for (see lookupQuery). The description names the namespace and the pod, so the board shows the lookup with the pod it
 * is about. Returns the new task's id, or undefined when there is nothing to look up or the pod already has a lookup.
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
  const target = podOf(task.description);
  // Without a namespace and a pod name the lookup could not be shown with its pod, or checked for duplicates.
  if (!query || !target) {
    return undefined;
  }

  const existing = (await board.listAllTasks()).some((t) => {
    const other = t.forAgent === "web" ? podOf(t.description) : undefined;
    return other?.namespace === target.namespace && other.pod === target.pod;
  });
  if (existing) {
    return undefined;
  }

  return board.addTask("lookup", lookupTaskDescription(target.namespace, target.pod, query), "web");
};
