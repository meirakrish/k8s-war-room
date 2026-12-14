import { request } from "node:http";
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

// The page reads the pods, grouped and worked out, from /api/pods. /api/board stays as it was.
describe("startViewServer: GET /api/pods", () => {
  const triageText = (namespace: string, pod: string) =>
    `Namespace: ${namespace}, Pod: ${pod}, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 4`;

  async function withPods() {
    const server = await start();
    const checkout = await server.board.addTask("triage", triageText("shop", "checkout-d6466c98c-kcwnw"), "logs");
    await server.board.claimTask("logs", checkout);
    await server.board.addPost(
      "logs",
      "finding",
      "Cause: no database URL\nNot visible: the environment",
      "FATAL: DATABASE_URL is not set",
      checkout,
    );
    await server.board.completeTask("logs", checkout);
    await server.board.addTask("triage", triageText("billing", "ledger-6cdbbf88d5-zp9fq"), "logs");
    return server;
  }
  const podsOf = async (server: Awaited<ReturnType<typeof start>>) =>
    (await (await fetch(server.at("/api/pods"))).json()) as {
      pods: { namespace: string; pod: string; state: string; tasks: { kind: string; cause?: string }[] }[];
      scopes: { key: string; pods: number; badge: string }[];
    };

  it("answers with one view for each pod, grouped and read from the board", async () => {
    const server = await withPods();

    const response = await fetch(server.at("/api/pods"));
    const body = await podsOf(server);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(body.pods.map((p) => [p.namespace, p.pod, p.state])).toEqual([
      ["shop", "checkout-d6466c98c-kcwnw", "done"],
      ["billing", "ledger-6cdbbf88d5-zp9fq", "waiting"],
    ]);
    expect(body.pods[0]!.tasks[0]).toMatchObject({ kind: "finding", cause: "no database URL" });
  });

  it("answers with the scopes: all namespaces first, then the namespaces the scan went through, even an empty one", async () => {
    const server = await withPods();
    server.update({
      scans: [
        { namespace: "billing", pods: 3, unhealthy: 2 },
        { namespace: "default", pods: 0, unhealthy: 0 },
        { namespace: "shop", pods: 6, unhealthy: 4 },
      ],
    });

    const { scopes } = await podsOf(server);

    expect(scopes.map((s) => s.key)).toEqual(["all", "billing", "default", "shop"]);
    expect(scopes.find((s) => s.key === "default")).toMatchObject({ pods: 0, badge: "no issues" });
    expect(scopes.find((s) => s.key === "all")).toMatchObject({ pods: 2 });
  });

  it("has only the namespaces the pods name before the scan has told it any", async () => {
    const server = await withPods();
    expect((await podsOf(server)).scopes.map((s) => s.key)).toEqual(["all", "shop", "billing"]);
  });

  it("reads the board again on every request, so changes show up", async () => {
    const server = await start();
    expect((await podsOf(server)).pods).toEqual([]);

    await server.board.addTask("triage", triageText("shop", "checkout-d6466c98c-kcwnw"), "logs");

    expect((await podsOf(server)).pods).toHaveLength(1);
  });

  it("answers 405 to anything but GET: the view only reads", async () => {
    const { at } = await start();
    expect((await fetch(at("/api/pods"), { method: "POST" })).status).toBe(405);
  });

  it("answers 500 when the board cannot be read, and keeps running", async () => {
    const broken: Board = {
      ...createMemoryBoard(),
      listAllPosts: async () => {
        throw new Error("board-mcp is gone");
      },
    };
    const { at } = await start(broken);

    expect((await fetch(at("/api/pods"))).status).toBe(500);
    expect((await fetch(at("/"))).status).toBe(200);
  });

  it("does not change what /api/board answers", async () => {
    const server = await withPods();
    const body = (await (await fetch(server.at("/api/board"))).json()) as { tasks: unknown[]; posts: unknown[] };
    expect(Object.keys(body).sort()).toEqual(["posts", "tasks"]);
    expect(body.tasks).toHaveLength(2);
  });
});

describe("startViewServer: the cluster in /api/run", () => {
  const runOf = async (server: Awaited<ReturnType<typeof start>>) =>
    (await (await fetch(server.at("/api/run"))).json()) as {
      run: { cluster?: unknown };
      header: { cluster: { version: string; nodes: string; problems: string[] } };
    };

  it("says unknown for the version and the nodes until the cluster has been asked", async () => {
    const { header } = await runOf(await start());
    expect(header.cluster).toEqual({ version: "unknown", nodes: "unknown", problems: [] });
  });

  it("shows the version and the nodes it is given with update()", async () => {
    const server = await start();

    server.update({
      cluster: {
        version: "v1.37.0",
        nodes: [{ name: "minikube", roles: ["control-plane"], ready: true }],
        problems: [],
      },
    });

    const { header } = await runOf(server);
    expect(header.cluster).toEqual({
      version: "v1.37.0",
      nodes: "1 / 1 ready",
      problems: [],
    });
  });

  it("shows what could not be read, and keeps the rest of the run", async () => {
    const server = await start(createMemoryBoard(), { context: "staging", model: "qwen3.5:9b" });

    server.update({
      cluster: { version: "v1.30.2", problems: ['Could not read the nodes of context "staging": forbidden'] },
    });

    const { run, header } = (await (await fetch(server.at("/api/run"))).json()) as {
      run: { context: string; status: string };
      header: { cluster: { version: string; nodes: string; problems: string[] } };
    };
    expect(header.cluster).toMatchObject({ version: "v1.30.2", nodes: "unknown" });
    expect(header.cluster.problems[0]).toMatch(/forbidden/);
    expect(run).toMatchObject({ context: "staging", status: "scanning" });
  });
});

// Only one agent runs at a time. A task that is inProgress is working only if it is the one the run is on.
describe("startViewServer: a task that got no result", () => {
  const triageText = (pod: string) =>
    `Namespace: shop, Pod: ${pod}, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 4`;

  async function withTwoClaimedTasks() {
    const server = await start();
    const first = await server.board.addTask("triage", triageText("a-5d4c8b7f9-aaaaa"), "logs");
    await server.board.claimTask("logs", first);
    const second = await server.board.addTask("triage", triageText("b-5d4c8b7f9-bbbbb"), "logs");
    await server.board.claimTask("logs", second);
    return { server, first, second };
  }
  const statuses = async (server: Awaited<ReturnType<typeof start>>) => {
    const body = (await (await fetch(server.at("/api/pods"))).json()) as {
      pods: { pod: string; state: string; tasks: { status: string }[] }[];
      scopes: { key: string; counts: Record<string, number> }[];
    };
    return { states: body.pods.map((p) => p.tasks[0]!.status), body };
  };

  it("shows the task the run is on as working, and the other as stalled", async () => {
    const { server, second } = await withTwoClaimedTasks();

    server.update({ status: "investigating", agent: "logs", taskIds: [second] });

    expect((await statuses(server)).states).toEqual(["stalled", "working"]);
  });

  it("shows both as stalled when the run is on no task", async () => {
    const { server } = await withTwoClaimedTasks();

    server.update({ status: "investigating", agent: "logs" });

    expect((await statuses(server)).states).toEqual(["stalled", "stalled"]);
  });

  it("shows both as stalled once the run has finished, even if it still names a task", async () => {
    const { server, second } = await withTwoClaimedTasks();

    server.update({ status: "finished", taskIds: [second] });

    expect((await statuses(server)).states).toEqual(["stalled", "stalled"]);
  });

  it("follows the run from one task to the next", async () => {
    const { server, first, second } = await withTwoClaimedTasks();

    server.update({ status: "investigating", taskIds: [first] });
    expect((await statuses(server)).states).toEqual(["working", "stalled"]);

    server.update({ taskIds: [second] });
    expect((await statuses(server)).states).toEqual(["stalled", "working"]);
  });

  it("shows every task the run is on as working", async () => {
    const { server, first, second } = await withTwoClaimedTasks();

    server.update({ status: "investigating", taskIds: [first, second] });

    expect((await statuses(server)).states).toEqual(["working", "working"]);
  });

  it("counts the stalled pods in the scopes, for the filter", async () => {
    const { server, second } = await withTwoClaimedTasks();

    server.update({ status: "investigating", taskIds: [second] });

    const { body } = await statuses(server);
    expect(body.scopes.find((s) => s.key === "all")!.counts).toMatchObject({ working: 1, stalled: 1 });
  });
});

// The link the terminal prints is http://127.0.0.1:5555/?token=..., so the page must be served at / with a query on it.
describe("startViewServer: an address with a query", () => {
  it("serves the page at / when the address has a query, as the terminal link does", async () => {
    const { at } = await start();

    const response = await fetch(at("/?token=abc123"));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<title>k8s war room</title>");
  });

  it.each(["/api/board", "/api/pods", "/api/run"])("ignores a query on %s", async (path) => {
    const { at } = await start();

    expect((await fetch(at(`${path}?x=1`))).status).toBe(200);
  });

  it("still answers 404 for a path that is not one of its own, with or without a query", async () => {
    const { at } = await start();

    expect((await fetch(at("/nope?token=abc"))).status).toBe(404);
    expect((await fetch(at("/api/board/extra?x=1"))).status).toBe(404);
  });

  it("does not take a query for part of the path: /?/api/board is the page, not the board", async () => {
    const { at } = await start();

    const response = await fetch(at("/?/api/board"));

    expect(await response.text()).toContain("<title>");
  });
});

// The script saves what is known about the run as it goes, so the server can say what it knows right now.
describe("startViewServer: what the run is now", () => {
  it("gives the run as it is, with what update() was given", async () => {
    const server = await start(createMemoryBoard(), { context: "minikube", model: "qwen3.5:9b" });

    server.update({ status: "investigating", agent: "logs", scans: [{ namespace: "shop", pods: 6, unhealthy: 4 }] });

    expect(server.current()).toMatchObject({
      context: "minikube",
      model: "qwen3.5:9b",
      status: "investigating",
      agent: "logs",
      scans: [{ namespace: "shop", pods: 6, unhealthy: 4 }],
    });
    expect(Date.parse(server.current().startedAt)).not.toBeNaN();
  });

  it("gives a copy: changing it changes nothing in the server", async () => {
    const server = await start(createMemoryBoard(), { context: "minikube", model: "qwen3.5:9b" });

    server.current().status = "finished";

    expect(server.current().status).toBe("scanning");
  });
});

describe("startViewServer: GET /api/skills", () => {
  it("lists the skills it was given", async () => {
    const skills = [{ name: "oomkilled", description: "Use when killed", body: "# Steps" }];
    const server = await startViewServer(createMemoryBoard(), 0, undefined, skills);

    const response = await fetch(`${server.url}/api/skills`);

    expect(await response.json()).toEqual({ skills });
    await server.close();
  });
});

describe("POST /api/rescan", () => {
  const headers = { "x-war-room": "rescan" };

  async function startRescannable() {
    const calls: number[] = [];
    const server = await startViewServer(createMemoryBoard(), 0, undefined, [], () => calls.push(1));
    closers.push(server.close);
    const post = (sent: Record<string, string> = headers) =>
      fetch(new URL("/api/rescan", server.url), { method: "POST", headers: sent });
    return { ...server, calls, post };
  }

  it("starts one rescan when the run has finished, and resets the run", async () => {
    const { post, calls, update, current } = await startRescannable();
    update({ status: "finished", scans: [{ namespace: "shop", pods: 1, unhealthy: 1 }] });

    expect((await post()).status).toBe(202);
    expect((await post()).status).toBe(409);
    expect(calls).toHaveLength(1);
    expect(current()).toMatchObject({ status: "scanning", scans: [] });
  });

  it("refuses while a check is running", async () => {
    const { post, calls } = await startRescannable();

    expect((await post()).status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it("refuses a request without the header, which is all another web page can send", async () => {
    const { post, calls, update } = await startRescannable();
    update({ status: "finished" });

    expect((await post({})).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("refuses another host name, which a page could point at this address", async () => {
    const { url, calls, update } = await startRescannable();
    update({ status: "finished" });

    const status = await new Promise<number | undefined>((done) => {
      const sent = { ...headers, host: "evil.example" };
      request(new URL("/api/rescan", url), { method: "POST", headers: sent }, (res) => done(res.statusCode)).end();
    });

    expect(status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("is not there for a saved run, which cannot be rescanned", async () => {
    const { at } = await start();

    expect((await fetch(at("/api/rescan"), { method: "POST", headers })).status).toBe(405);
  });
});

describe("POST /api/stop", () => {
  async function startStoppable() {
    const server = await startViewServer(createMemoryBoard(), 0, undefined, [], () => {});
    closers.push(server.close);
    const post = (action: string) =>
      fetch(new URL("/api/stop", server.url), { method: "POST", headers: { "x-war-room": action } });
    return { ...server, post };
  }

  it("asks a running check to stop", async () => {
    const { post, current } = await startStoppable();

    expect((await post("stop")).status).toBe(202);
    expect(current().stopRequested).toBe(true);
  });

  it("refuses when nothing is running, and without its own header", async () => {
    const { post, update, current } = await startStoppable();

    expect((await post("rescan")).status).toBe(403);
    update({ status: "finished" });
    expect((await post("stop")).status).toBe(409);
    expect(current().stopRequested).toBeUndefined();
  });
});
