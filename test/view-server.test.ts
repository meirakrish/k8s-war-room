import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { Board } from "../src/board/types.ts";
import { startViewServer } from "../src/view/server.ts";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function start(board: Board = createMemoryBoard(), info?: { context: string; model: string }) {
  const server = await startViewServer(board, 0, info); // 0: any free port
  closers.push(server.close);
  return { ...server, board, at: (path: string) => new URL(path, server.url) };
}

describe("startViewServer", () => {
  it("returns a local url with the real port", async () => {
    const { url } = await start();

    const { hostname, port } = new URL(url);

    expect(hostname).toBe("127.0.0.1");
    expect(Number(port)).toBeGreaterThan(0);
  });

  it("GET / answers with the page", async () => {
    const { at } = await start();

    const response = await fetch(at("/"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toContain("<title>k8s war room</title>");
  });

  it("GET /api/board answers with the tasks and the posts as JSON", async () => {
    const { at, board } = await start();
    const taskId = await board.addTask("triage", "check the logs", "logs");
    await board.addPost("logs", "finding", "no database URL", "FATAL", taskId);

    const response = await fetch(at("/api/board"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ tasks: await board.listAllTasks(), posts: await board.listAllPosts() });
  });

  it("reads the board again on every request, so changes show up", async () => {
    const { at, board } = await start();
    expect(await (await fetch(at("/api/board"))).json()).toEqual({ tasks: [], posts: [] });

    await board.addTask("triage", "a new task", "logs");

    const { tasks } = (await (await fetch(at("/api/board"))).json()) as { tasks: unknown[] };
    expect(tasks).toHaveLength(1);
  });

  it.each(["/nope", "/index.html", "/api", "/api/board/extra", "/package.json", "/%2e%2e/package.json"])(
    "answers 404 for %s",
    async (path) => {
      const { at } = await start();

      expect((await fetch(at(path))).status).toBe(404);
    },
  );

  it.each(["POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"])(
    "answers 405 to %s: the view only reads",
    async (method) => {
      const { at } = await start();

      expect((await fetch(at("/api/board"), { method })).status).toBe(405);
    },
  );

  it("answers 500 when the board cannot be read, and keeps running", async () => {
    const broken: Board = {
      ...createMemoryBoard(),
      listAllTasks: async () => {
        throw new Error("board-mcp is gone");
      },
    };
    const { at } = await start(broken);

    expect((await fetch(at("/api/board"))).status).toBe(500);
    expect((await fetch(at("/"))).status).toBe(200);
  });

  it("does not accept connections on the machine's network address", async () => {
    const { url } = await start();
    const address = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
    if (!address) return; // a machine with no network has nothing to check

    await expect(fetch(`http://${address}:${new URL(url).port}/`)).rejects.toThrow();
  });

  it("rejects, instead of crashing, when the port is already taken", async () => {
    const { url } = await start();
    const takenPort = Number(new URL(url).port);

    await expect(startViewServer(createMemoryBoard(), takenPort)).rejects.toThrow(/EADDRINUSE/);
  });

  it("stops answering after close()", async () => {
    const server = await startViewServer(createMemoryBoard(), 0);

    await server.close();

    await expect(fetch(server.url)).rejects.toThrow();
  });
});

// The run: which cluster and model, what Triage found, and what the team is doing. It is not on the board, so the
// script tells the server about it as it goes, and the page reads it from /api/run.
describe("startViewServer: GET /api/run", () => {
  const info = { context: "minikube", model: "qwen3.5:9b" };

  it("answers with the context and the model it was started with, before anything has happened", async () => {
    const { at } = await start(createMemoryBoard(), info);

    const response = await fetch(at("/api/run"));
    const body = (await response.json()) as { run: Record<string, unknown>; header: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(body.run).toMatchObject({ ...info, status: "scanning", scans: [] });
    expect(String(body.header.headline)).toContain("minikube");
  });

  it("records when the run started, as a date that is not in the future", async () => {
    const before = Date.now();
    const { at } = await start(createMemoryBoard(), info);

    const { run } = (await (await fetch(at("/api/run"))).json()) as { run: { startedAt: string } };

    expect(new Date(run.startedAt).toISOString()).toBe(run.startedAt);
    expect(Date.parse(run.startedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(run.startedAt)).toBeLessThanOrEqual(Date.now());
  });

  it("works when started without any run information, as the board-only tests do", async () => {
    const { at } = await start();

    const response = await fetch(at("/api/run"));

    expect(response.status).toBe(200);
    expect(((await response.json()) as { run: { status: string } }).run.status).toBe("scanning");
  });

  it("shows what update() was given, on the next request, and keeps what it was not given", async () => {
    const server = await start(createMemoryBoard(), info);

    server.update({ status: "investigating", agent: "logs", scans: [{ namespace: "shop", pods: 5, unhealthy: 3 }] });

    const { run, header } = (await (await fetch(server.at("/api/run"))).json()) as {
      run: Record<string, unknown>;
      header: { checked: string; state: string };
    };
    expect(run).toMatchObject({ ...info, status: "investigating", agent: "logs" });
    expect(header.checked).toBe("5 pods checked, 3 unhealthy");
    expect(header.state).toContain("logs");
  });

  it("changes with each update, so the page can follow the run", async () => {
    const server = await start(createMemoryBoard(), info);
    const statusNow = async () =>
      ((await (await fetch(server.at("/api/run"))).json()) as { run: { status: string } }).run.status;

    expect(await statusNow()).toBe("scanning");
    server.update({ status: "investigating" });
    expect(await statusNow()).toBe("investigating");
    server.update({ status: "finished" });
    expect(await statusNow()).toBe("finished");
  });

  it("answers 405 to anything but GET: the view only reads", async () => {
    const { at } = await start(createMemoryBoard(), info);

    expect((await fetch(at("/api/run"), { method: "POST" })).status).toBe(405);
    expect((await fetch(at("/api/run"), { method: "DELETE" })).status).toBe(405);
  });

  it("does not change what /api/board answers", async () => {
    const { at, board } = await start(createMemoryBoard(), info);
    await board.addTask("triage", "check the logs", "logs");

    expect(Object.keys((await (await fetch(at("/api/board"))).json()) as object).sort()).toEqual(["posts", "tasks"]);
  });
});
