import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRunBoard, formatRuns, listRuns, readRunInfo, saveRunInfo } from "../src/board/runs.ts";
import { createSqliteBoard, type SqliteBoard } from "../src/board/sqlite.ts";

// The board is kept in SQLite, one file for each run, so an approval and the whole investigation survive the script and can
// be looked at later. The rules of a board (a task is claimed once, only its agent claims it, ...) are tested for every
// kind of board in board.test.ts. These are the tests of what is particular to a file.
const open: SqliteBoard[] = [];
afterEach(() => {
  for (const board of open.splice(0)) board.close();
});
const track = (board: SqliteBoard) => {
  open.push(board);
  return board;
};
const tempDir = () => mkdtemp(join(tmpdir(), "war-room-runs-"));

describe("a board in a file", () => {
  it("keeps tasks and posts after it is closed and opened again, in the order they were made", async () => {
    const path = join(await tempDir(), "run.db");
    const first = createSqliteBoard(path);
    const a = await first.addTask("triage", "Namespace: shop, Pod: a", "logs");
    const b = await first.addTask("triage", "Namespace: shop, Pod: b", "events");
    await first.claimTask("logs", a);
    await first.addPost("logs", "finding", "Cause: x\nNot visible: y", "evidence one", a);
    await first.addPost("web", "hypothesis", "Explanation: z\nNot verified: w", "https://example.com", b);
    await first.addPost("triage", "finding", "a note about no task", "none");
    const tasks = await first.listAllTasks();
    const posts = await first.listAllPosts();
    first.close();

    const second = track(createSqliteBoard(path));

    expect(await second.listAllTasks()).toEqual(tasks);
    expect(await second.listAllPosts()).toEqual(posts);
    expect((await second.listAllTasks()).map((t) => t.id)).toEqual([a, b]);
  });

  it("keeps a task's state: who claimed it, and whether it is closed", async () => {
    const path = join(await tempDir(), "run.db");
    const first = createSqliteBoard(path);
    const id = await first.addTask("triage", "task", "logs");
    await first.claimTask("logs", id);
    await first.completeTask("logs", id);
    first.close();

    const [task] = await track(createSqliteBoard(path)).listAllTasks();

    expect(task).toMatchObject({ id, status: "closed", claimedBy: "logs", forAgent: "logs", author: "triage" });
  });

  it("goes on from where it was: new tasks get new ids and come after the old ones", async () => {
    const path = join(await tempDir(), "run.db");
    const first = createSqliteBoard(path);
    const old = await first.addTask("triage", "old", "logs");
    first.close();

    const second = track(createSqliteBoard(path));
    const fresh = await second.addTask("triage", "new", "logs");

    expect(fresh).not.toBe(old);
    expect((await second.listAllTasks()).map((t) => t.description)).toEqual(["old", "new"]);
  });

  it("still enforces the rules on a task from an earlier open: a closed task cannot be claimed again", async () => {
    const path = join(await tempDir(), "run.db");
    const first = createSqliteBoard(path);
    const id = await first.addTask("triage", "task", "logs");
    await first.claimTask("logs", id);
    await first.completeTask("logs", id);
    first.close();

    const second = track(createSqliteBoard(path));

    expect(await second.claimTask("logs", id)).toBe(false);
    expect(await second.completeTask("logs", id)).toBe(false);
  });

  it("stores any text as it is: quotes, newlines, SQL, unicode and a very long line", async () => {
    const board = track(createSqliteBoard(":memory:"));
    const nasty = `it's "quoted"; DROP TABLE tasks; --\nsecond line\t✓ ünïcode 日本語 ${"x".repeat(20_000)}`;

    const id = await board.addTask("triage", nasty, "logs");
    await board.addPost("logs", "finding", nasty, nasty, id);

    expect((await board.listAllTasks())[0]!.description).toBe(nasty);
    const [post] = await board.listAllPosts();
    expect([post!.text, post!.evidence]).toEqual([nasty, nasty]);
    expect(await board.listAllTasks()).toHaveLength(1);
  });

  it("gives a post with no task no taskId, and a task nobody claimed no claimedBy, as the memory board does", async () => {
    const board = track(createSqliteBoard(":memory:"));
    await board.addTask("triage", "task", "logs");
    await board.addPost("triage", "finding", "note", "evidence");

    const [task] = await board.listAllTasks();
    const [post] = await board.listAllPosts();

    expect(Object.hasOwn(task!, "claimedBy")).toBe(false);
    expect(Object.hasOwn(post!, "taskId")).toBe(false);
  });

  it("returns copies: changing what it gave back changes nothing in the board", async () => {
    const board = track(createSqliteBoard(":memory:"));
    await board.addTask("triage", "task", "logs");

    const [task] = await board.listAllTasks();
    task!.description = "changed";

    expect((await board.listAllTasks())[0]!.description).toBe("task");
  });

  it("says clearly when the file is not a board", async () => {
    const path = join(await tempDir(), "notes.db");
    writeFileSync(path, "this is not a database, it is a note");

    expect(() => createSqliteBoard(path)).toThrow(new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });
});

describe("a board opened for reading only", () => {
  async function savedRun() {
    const path = join(await tempDir(), "run.db");
    const board = createSqliteBoard(path);
    const id = await board.addTask("triage", "task", "logs");
    await board.addPost("logs", "finding", "text", "evidence", id);
    board.close();
    return { path, id };
  }

  it("shows what was saved", async () => {
    const { path, id } = await savedRun();

    const board = track(createSqliteBoard(path, { readOnly: true }));

    expect((await board.listAllTasks()).map((t) => t.id)).toEqual([id]);
    expect(await board.listAllPosts()).toHaveLength(1);
    expect(await board.listTaskPosts(id)).toHaveLength(1);
    expect(await board.listOpenTasks("logs")).toHaveLength(1);
  });

  it("says it is read-only", async () => {
    const { path } = await savedRun();
    expect(track(createSqliteBoard(path, { readOnly: true })).readOnly).toBe(true);
    expect(track(createSqliteBoard(":memory:")).readOnly).toBe(false);
  });

  it("refuses to change anything, with a message that says why", async () => {
    const { path, id } = await savedRun();
    const board = track(createSqliteBoard(path, { readOnly: true }));

    await expect(board.addTask("triage", "x", "logs")).rejects.toThrow(/read-only/i);
    await expect(board.claimTask("logs", id)).rejects.toThrow(/read-only/i);
    await expect(board.completeTask("logs", id)).rejects.toThrow(/read-only/i);
    await expect(board.addPost("logs", "finding", "x", "y", id)).rejects.toThrow(/read-only/i);
    expect(await board.listAllTasks()).toHaveLength(1);
    expect(await board.listAllPosts()).toHaveLength(1);
  });

  it("leaves the file as it was", async () => {
    const { path } = await savedRun();
    const before = await track(createSqliteBoard(path, { readOnly: true })).listAllPosts();

    const again = await track(createSqliteBoard(path, { readOnly: true })).listAllPosts();

    expect(again).toEqual(before);
  });

  it("fails clearly for a file that is not there, and does not make it", async () => {
    const path = join(await tempDir(), "missing.db");

    expect(() => createSqliteBoard(path, { readOnly: true })).toThrow();
    expect(existsSync(path)).toBe(false);
  });

  it("can be opened while the run that is writing it is still going", async () => {
    const path = join(await tempDir(), "run.db");
    const live = track(createSqliteBoard(path));
    await live.addTask("triage", "one", "logs");

    const viewer = track(createSqliteBoard(path, { readOnly: true }));
    expect(await viewer.listAllTasks()).toHaveLength(1);

    await live.addTask("triage", "two", "logs");
    expect(await viewer.listAllTasks()).toHaveLength(2);
  });
});

describe("a run: one file for each", () => {
  const at = (iso: string) => new Date(iso);

  it("makes the directory if it is not there, and a file named by the time the run started", async () => {
    const dir = join(await tempDir(), "runs", "nested");

    const { board, path } = createRunBoard(dir, at("2026-12-06T14:18:12.345Z"));
    track(board);

    expect(path).toBe(join(dir, "2026-12-06T14-18-12-345Z.db"));
    expect(existsSync(path)).toBe(true);
  });

  it("names the file so that sorting the names puts the runs in time order, and with no character a file system objects to", async () => {
    const dir = await tempDir();
    const names = ["2026-12-06T09:00:00.000Z", "2026-12-06T14:18:12.345Z", "2027-01-01T00:00:00.000Z"].map((iso) =>
      createRunBoard(dir, at(iso)).path.split("/").pop()!,
    );

    expect([...names].sort()).toEqual(names);
    for (const name of names) expect(name).toMatch(/^[0-9A-Za-z._-]+$/);
  });

  it("does not overwrite a run that began at the same moment", async () => {
    const dir = await tempDir();
    const first = createRunBoard(dir, at("2026-12-06T14:18:12.345Z"));
    const second = createRunBoard(dir, at("2026-12-06T14:18:12.345Z"));
    track(first.board);
    track(second.board);
    await first.board.addTask("triage", "first", "logs");

    expect(second.path).not.toBe(first.path);
    expect(await second.board.listAllTasks()).toEqual([]);
    expect(readdirSync(dir).filter((f) => f.endsWith(".db"))).toHaveLength(2);
  });

  it("starts empty", async () => {
    const { board } = createRunBoard(await tempDir());
    track(board);
    expect(await board.listAllTasks()).toEqual([]);
    expect(await board.listAllPosts()).toEqual([]);
  });
});

describe("what is known about a run", () => {
  const info = {
    context: "minikube",
    model: "qwen3.5:9b",
    startedAt: "2026-12-06T14:18:12.345Z",
    status: "finished",
    scans: [{ namespace: "shop", pods: 6, unhealthy: 4 }],
  };

  it("is kept in the same file, and read back", async () => {
    const { board, path } = createRunBoard(await tempDir());
    saveRunInfo(path, info);
    board.close();

    expect(readRunInfo(path)).toEqual(info);
  });

  it("is replaced by the next save, not added to", async () => {
    const { board, path } = createRunBoard(await tempDir());
    track(board);
    saveRunInfo(path, { ...info, status: "scanning" });
    saveRunInfo(path, { ...info, status: "finished" });

    expect(readRunInfo(path)).toMatchObject({ status: "finished" });
  });

  it("can be saved while the board is open and being written to", async () => {
    const { board, path } = createRunBoard(await tempDir());
    track(board);
    await board.addTask("triage", "task", "logs");

    saveRunInfo(path, info);
    await board.addTask("triage", "another", "logs");

    expect(readRunInfo(path)).toEqual(info);
    expect(await board.listAllTasks()).toHaveLength(2);
  });

  it("does not touch the tasks and posts", async () => {
    const { board, path } = createRunBoard(await tempDir());
    track(board);
    await board.addTask("triage", "task", "logs");

    saveRunInfo(path, info);

    expect(await board.listAllTasks()).toHaveLength(1);
  });

  it("is nothing for a run that never saved any", async () => {
    const { board, path } = createRunBoard(await tempDir());
    board.close();
    expect(readRunInfo(path)).toBeUndefined();
  });
});

describe("listRuns", () => {
  it("gives nothing for an empty directory, or one that is not there", async () => {
    expect(listRuns(await tempDir())).toEqual([]);
    expect(listRuns(join(await tempDir(), "nope"))).toEqual([]);
  });

  it("lists the runs, newest first, with how much each holds and what is known about it", async () => {
    const dir = await tempDir();
    const older = createRunBoard(dir, new Date("2026-12-05T10:00:00.000Z"));
    await older.board.addTask("triage", "one", "logs");
    saveRunInfo(older.path, {
      context: "minikube",
      model: "qwen3.5:9b",
      startedAt: "2026-12-05T10:00:00.000Z",
      status: "finished",
    });
    older.board.close();
    const newer = createRunBoard(dir, new Date("2026-12-06T10:00:00.000Z"));
    const id = await newer.board.addTask("triage", "one", "logs");
    await newer.board.addTask("triage", "two", "events");
    await newer.board.addPost("logs", "finding", "text", "evidence", id);
    saveRunInfo(newer.path, {
      context: "staging",
      model: "qwen3.5:9b",
      startedAt: "2026-12-06T10:00:00.000Z",
      status: "investigating",
    });
    newer.board.close();

    const runs = listRuns(dir);

    expect(runs.map((r) => r.path)).toEqual([newer.path, older.path]);
    expect(runs[0]).toMatchObject({ context: "staging", status: "investigating", tasks: 2, posts: 1 });
    expect(runs[1]).toMatchObject({ context: "minikube", status: "finished", tasks: 1, posts: 0 });
  });

  it("still lists a run that saved no information, with its counts", async () => {
    const dir = await tempDir();
    const run = createRunBoard(dir);
    await run.board.addTask("triage", "one", "logs");
    run.board.close();

    const [entry] = listRuns(dir);

    expect(entry).toMatchObject({ path: run.path, tasks: 1, posts: 0 });
    expect(entry!.context).toBeUndefined();
  });

  it("skips files that are not runs, and a file that is not a database, instead of failing", async () => {
    const dir = await tempDir();
    const good = createRunBoard(dir);
    good.board.close();
    writeFileSync(join(dir, "notes.txt"), "hello");
    writeFileSync(join(dir, "broken.db"), "not a database");
    writeFileSync(join(dir, "empty.db"), "");

    expect(listRuns(dir).map((r) => r.path)).toEqual([good.path]);
  });

  it("can list a run that is still being written", async () => {
    const dir = await tempDir();
    const live = createRunBoard(dir);
    track(live.board);
    await live.board.addTask("triage", "one", "logs");

    expect(listRuns(dir)[0]).toMatchObject({ tasks: 1 });
  });

  it("does not change any file", async () => {
    const dir = await tempDir();
    const run = createRunBoard(dir);
    await run.board.addTask("triage", "one", "logs");
    run.board.close();

    listRuns(dir);

    const again = track(createSqliteBoard(run.path, { readOnly: true }));
    expect(await again.listAllTasks()).toHaveLength(1);
  });
});

describe("formatRuns", () => {
  it("says there are none, and where they are kept, when the list is empty", () => {
    expect(formatRuns([], "runs")).toMatch(/no saved runs/i);
    expect(formatRuns([], "runs")).toContain("runs");
  });

  it("gives a line for each run, with its file, when it started, its context and model and how much it holds", () => {
    const text = formatRuns(
      [
        {
          path: "runs/b.db",
          name: "b.db",
          tasks: 14,
          posts: 18,
          context: "minikube",
          model: "qwen3.5:9b",
          startedAt: "2026-12-06T14:18:12.345Z",
          status: "finished",
        },
        { path: "runs/a.db", name: "a.db", tasks: 9, posts: 12 },
      ],
      "runs",
    );
    const lines = text.split("\n").filter((line) => line.includes(".db"));

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("runs/b.db");
    expect(lines[0]).toContain("minikube");
    expect(lines[0]).toContain("qwen3.5:9b");
    expect(lines[0]).toContain("14 tasks");
    expect(lines[0]).toContain("finished");
    expect(lines[1]).toContain("runs/a.db");
    expect(lines[1]).toContain("9 tasks");
  });

  it("says how to open one", () => {
    expect(formatRuns([{ path: "runs/a.db", name: "a.db", tasks: 1, posts: 0 }], "runs")).toMatch(/--replay/);
  });

  it("says one task, not one tasks", () => {
    expect(formatRuns([{ path: "runs/a.db", name: "a.db", tasks: 1, posts: 1 }], "runs")).toContain("1 task,");
  });
});
