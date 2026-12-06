// One file for each run. A run's board is a SQLite file in a directory, named by the time the run started, and what is known
// about the run (its context, model, namespaces, status) is kept in the same file. So a run is one file, and the runs of a
// directory can be listed and opened again.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSqliteBoard, type SqliteBoard } from "./sqlite.ts";

/** What is known about a run. The script saves it as the run goes. */
export type RunInfo = Record<string, unknown>;

export interface RunSummary {
  path: string;
  /** The file's name, which is the time the run started. */
  name: string;
  tasks: number;
  posts: number;
  context?: string;
  model?: string;
  startedAt?: string;
  status?: string;
}

/** A file name from a time: sortable, and with no character a file system objects to. */
const stampOf = (date: Date): string => date.toISOString().replace(/[:.]/g, "-");

/**
 * Makes the directory if it is not there, and a new run in it: an empty board in a file named by the time the run started.
 * A run that starts at the same moment as another gets its own file, never the other's.
 */
export function createRunBoard(dir: string, now: Date = new Date()): { board: SqliteBoard; path: string } {
  mkdirSync(dir, { recursive: true });
  for (let attempt = 1; ; attempt++) {
    const path = join(dir, `${stampOf(now)}${attempt === 1 ? "" : `-${attempt}`}.db`);
    try {
      closeSync(openSync(path, "wx")); // claims the name: fails if the file is there, so no run overwrites another
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    return { board: createSqliteBoard(path), path };
  }
}

/** Saves what is known about a run in its file, in place of what was saved before. Can be done while the board is open. */
export function saveRunInfo(path: string, info: RunInfo): void {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('run', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(JSON.stringify(info));
  } finally {
    db.close();
  }
}

/** What was saved about a run, or undefined if nothing was. */
export function readRunInfo(path: string): RunInfo | undefined {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const row = db.prepare("SELECT value FROM meta WHERE key = 'run'").get() as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as RunInfo) : undefined;
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/**
 * The runs saved in a directory, newest first, with how much each holds and what is known about it. A file that is not a
 * run, or is broken, is skipped. A directory that is not there has none. Nothing is changed, and a run that is still being
 * written can be listed.
 */
export function listRuns(dir: string): RunSummary[] {
  if (!existsSync(dir)) {
    return [];
  }

  const runs: RunSummary[] = [];
  for (const name of readdirSync(dir)
    .filter((file) => file.endsWith(".db"))
    .sort()
    .reverse()) {
    const path = join(dir, name);
    try {
      const board = createSqliteBoard(path, { readOnly: true });
      board.close();
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const count = (table: string) =>
          Number((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
        const info = readRunInfo(path);
        runs.push({
          path,
          name,
          tasks: count("tasks"),
          posts: count("posts"),
          ...(text(info?.context) && { context: text(info?.context) }),
          ...(text(info?.model) && { model: text(info?.model) }),
          ...(text(info?.startedAt) && { startedAt: text(info?.startedAt) }),
          ...(text(info?.status) && { status: text(info?.status) }),
        });
      } finally {
        db.close();
      }
    } catch {
      // not a run: skip it
    }
  }
  return runs;
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The saved runs as text for the terminal: one line each, newest first, and how to open one. */
export function formatRuns(runs: readonly RunSummary[], dir: string): string {
  if (runs.length === 0) {
    return `No saved runs in ${dir}.`;
  }
  const lines = runs.map((run) =>
    [
      run.path,
      run.startedAt ?? run.name.replace(/\.db$/, ""),
      run.context ?? "-",
      run.model ?? "-",
      `${plural(run.tasks, "task")}, ${plural(run.posts, "post")}`,
      run.status ?? "-",
    ].join("  "),
  );
  return [`Saved runs in ${dir}, newest first:`, ...lines, "", "Open one with: pnpm war-room --replay <file>"].join(
    "\n",
  );
}
