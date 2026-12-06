// The board in SQLite. The same rules as the memory board, kept in a file, so the whole investigation survives the script
// and can be looked at later. Nothing here knows about MCP or the page: it is a Board, like the memory one.
import { DatabaseSync } from "node:sqlite";
import { quickId } from "./ids.ts";
import type { Board, Post, PostType, Task, TaskStatus } from "./types.ts";

export interface SqliteBoard extends Board {
  /** True for a board opened from a saved run: it shows what was saved and refuses every change. */
  readonly readOnly: boolean;
  close(): void;
}

interface TaskRow {
  id: string;
  status: string;
  description: string;
  author: string;
  claimed_by: string | null;
  for_agent: string;
}

interface PostRow {
  task_id: string | null;
  author: string;
  text: string;
  evidence: string;
  type: string;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tasks (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    description TEXT NOT NULL,
    author TEXT NOT NULL,
    claimed_by TEXT,
    for_agent TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS posts (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT,
    author TEXT NOT NULL,
    text TEXT NOT NULL,
    evidence TEXT NOT NULL,
    type TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS posts_task ON posts (task_id);
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

// a task or a post, as the Board interface has it: a field that is not set is absent, not null
const toTask = (row: TaskRow): Task => ({
  id: row.id,
  status: row.status as TaskStatus,
  description: row.description,
  author: row.author,
  ...(row.claimed_by !== null && { claimedBy: row.claimed_by }),
  forAgent: row.for_agent,
});

const toPost = (row: PostRow): Post => ({
  ...(row.task_id !== null && { taskId: row.task_id }),
  author: row.author,
  text: row.text,
  evidence: row.evidence,
  type: row.type as PostType,
});

const READ_ONLY = "This board is read-only: it was opened from a saved run";

/**
 * Opens the board in the file at `path`, making it if it is not there. `:memory:` is a board that lives only as long as
 * the process, for tests. Opened `readOnly`, it shows what is in the file and refuses every change, and a file that is not
 * there is an error and is not made. Throws, naming the path, if the file is not a board.
 */
export function createSqliteBoard(path: string, options: { readOnly?: boolean } = {}): SqliteBoard {
  const readOnly = options.readOnly === true;
  const db = new DatabaseSync(path, { readOnly });

  try {
    db.exec("PRAGMA busy_timeout = 5000");
    if (!readOnly) {
      // WAL lets another process read the file, to list or to show a run, while this one is writing it
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec(SCHEMA);
    }
    // a file that is not a board fails here, whether it was opened for writing or for reading
    db.prepare("SELECT count(*) FROM tasks").get();
    db.prepare("SELECT count(*) FROM posts").get();
  } catch (error) {
    db.close();
    throw new Error(`${path} is not a board: ${error instanceof Error ? error.message : String(error)}`);
  }

  const listTasks = db.prepare("SELECT id, status, description, author, claimed_by, for_agent FROM tasks ORDER BY seq");
  const listOpen = db.prepare(
    "SELECT id, status, description, author, claimed_by, for_agent FROM tasks WHERE for_agent = ? AND status = 'open' ORDER BY seq",
  );
  const insertTask = db.prepare(
    "INSERT INTO tasks (id, status, description, author, for_agent) VALUES (?, 'open', ?, ?, ?)",
  );
  // claimed once, by the agent the task is for, and only while it is open: one statement, so two claims cannot both win
  const claim = db.prepare(
    "UPDATE tasks SET status = 'inProgress', claimed_by = ? WHERE id = ? AND status = 'open' AND claimed_by IS NULL AND for_agent = ?",
  );
  const complete = db.prepare(
    "UPDATE tasks SET status = 'closed' WHERE id = ? AND claimed_by = ? AND status = 'inProgress'",
  );
  const listPosts = db.prepare("SELECT task_id, author, text, evidence, type FROM posts ORDER BY seq");
  const listForTask = db.prepare(
    "SELECT task_id, author, text, evidence, type FROM posts WHERE task_id = ? ORDER BY seq",
  );
  const insertPost = db.prepare("INSERT INTO posts (task_id, author, text, evidence, type) VALUES (?, ?, ?, ?, ?)");

  const refuse = async (): Promise<never> => {
    throw new Error(READ_ONLY);
  };
  let closed = false;

  return {
    readOnly,

    close(): void {
      if (!closed) {
        closed = true;
        db.close();
      }
    },

    async listAllTasks(): Promise<Task[]> {
      return (listTasks.all() as unknown as TaskRow[]).map(toTask);
    },

    async listOpenTasks(agent: string): Promise<Task[]> {
      return (listOpen.all(agent) as unknown as TaskRow[]).map(toTask);
    },

    addTask: readOnly
      ? refuse
      : async (agent: string, description: string, forAgent: string): Promise<string> => {
          const id = quickId();
          insertTask.run(id, description, agent, forAgent);
          return id;
        },

    claimTask: readOnly
      ? refuse
      : async (agent: string, taskId: string): Promise<boolean> =>
          Number(claim.run(agent, taskId, agent).changes) === 1,

    completeTask: readOnly
      ? refuse
      : async (agent: string, taskId: string): Promise<boolean> => Number(complete.run(taskId, agent).changes) === 1,

    addPost: readOnly
      ? refuse
      : async (agent: string, type: PostType, text: string, evidence: string, taskId?: string): Promise<void> => {
          insertPost.run(taskId ?? null, agent, text, evidence, type);
        },

    async listAllPosts(): Promise<Post[]> {
      return (listPosts.all() as unknown as PostRow[]).map(toPost);
    },

    async listTaskPosts(taskId: string): Promise<Post[]> {
      return (listForTask.all(taskId) as unknown as PostRow[]).map(toPost);
    },
  };
}
