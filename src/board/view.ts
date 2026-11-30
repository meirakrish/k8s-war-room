// A compact, readable picture of the board, grouped by pod. It only formats; it never changes the board.
import type { Post, Task } from "./types.ts";

// A Deployment's pod name: <name>-<replicaset hash>-<5 characters>. Tasks and posts have no pod field yet,
// so the heading is read from their text. Other kinds of names fall back to a generic heading.
const POD_NAME = /\b[a-z0-9][a-z0-9-]*-[a-z0-9]{8,10}-[a-z0-9]{5}\b/;

const heading = (text: string, fallback: string): string => POD_NAME.exec(text)?.[0] ?? fallback;

/** Lines up a labelled value; further lines of the value are indented under the first one. */
const field = (label: string, value: string): string =>
  `  ${label.padEnd(13)}${value.split("\n").join(`\n${" ".repeat(15)}`)}`;

function postLines(post: Post): string[] {
  return [field(`${post.author}:`, `[${post.type}] ${post.text}`), field("evidence:", post.evidence)];
}

export function formatBoard(tasks: readonly Task[], posts: readonly Post[]): string {
  const blocks = tasks.map((task) => {
    const status = task.claimedBy ? `${task.status} by ${task.claimedBy}` : `${task.status}, for ${task.forAgent}`;
    const results = posts.filter((p) => p.taskId === task.id);
    return [
      `${heading(task.description, `task ${task.id}`)}  [${status}]`,
      field("task:", task.description),
      ...(results.length > 0 ? results.flatMap(postLines) : [field("result:", "none yet")]),
    ].join("\n");
  });

  // posts that belong to no task, for example Triage's note about a pod that never started
  for (const post of posts.filter((p) => !tasks.some((t) => t.id === p.taskId))) {
    blocks.push([`${heading(`${post.text} ${post.evidence}`, "general")}  [no task]`, ...postLines(post)].join("\n"));
  }

  return blocks.length > 0 ? blocks.join("\n\n") : "The board is empty.";
}
