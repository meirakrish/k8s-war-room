import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createReviewTasks } from "../src/agents/review.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { Board } from "../src/board/types.ts";
import { proposalToPost, type Proposal } from "../src/remediation/proposal.ts";
import { reviewToPost } from "../src/remediation/review.ts";
import { proposalStatuses } from "../src/remediation/status.ts";
import { startViewServer } from "../src/view/server.ts";
import { createSqliteBoard } from "../src/board/sqlite.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The page has only ever read. Approving is the first request that changes anything, so it is guarded: a secret for each
// run that only the terminal link and the page know, a check of where the request says it came from, and a proposal that
// the reviewer has passed. Any website open in the same browser can send a request to a localhost page, so the token
// matters. Approving records the engineer's approval on the board. It runs nothing, and it never sends the command back.
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const memory: Proposal = {
  namespace: "shop",
  workload: "recommender",
  summary: "Raise the memory limit of recommender from 64Mi to 256Mi",
  reason: "The container was killed at its 64Mi memory limit.",
  risk: "Uses more memory on the node.",
  change: { action: "set_memory_limit", container: "app", memory: "256Mi" },
};
const manual: Proposal = { ...memory, change: { action: "manual" } };
const remediationText =
  "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, owner: Deployment/recommender\nCause: killed for exceeding its memory limit\nEvidence: reason OOMKilled";
const ok = {
  verdict: "ok",
  reasons: "The container exists and the new limit is higher.",
  checked: "get_workload showed app at 64Mi.",
} as const;
const block = {
  verdict: "block",
  reasons: "The proposal names a container the Deployment does not have.",
  checked: "get_workload showed only app.",
} as const;

async function start(board: Board = createMemoryBoard()) {
  const server = await startViewServer(board, 0, { context: "minikube", model: "qwen3.5:9b" });
  closers.push(server.close);
  return { ...server, board, port: Number(new URL(server.url).port) };
}

/** A proposal from the remediator, and a verdict from the reviewer unless it is left out. Returns the proposal task's id. */
async function proposalWith(board: Board, verdict?: typeof ok | typeof block, proposal: Proposal = memory) {
  const id = await board.addTask("remediation", remediationText, "remediator");
  await board.claimTask("remediator", id);
  const post = proposalToPost(proposal);
  await board.addPost("remediator", post.type, post.text, post.evidence, id);
  await board.completeTask("remediator", id);

  if (verdict) {
    const [reviewTask] = await createReviewTasks(board);
    await board.claimTask("reviewer", reviewTask!);
    const review = reviewToPost(verdict);
    await board.addPost("reviewer", review.type, review.text, review.evidence, reviewTask);
    await board.completeTask("reviewer", reviewTask!);
  }
  return id;
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: () => Record<string, unknown>;
}

/** A request with exactly the headers given, so the Host and the Origin can be anything, as an attacker's would be. */
function send(
  port: number,
  options: { method?: string; path?: string; headers?: Record<string, string | undefined>; body?: string },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers = Object.fromEntries(
      Object.entries(options.headers ?? {}).filter(([, value]) => value !== undefined),
    ) as Record<string, string>;
    const req = http.request(
      { host: "127.0.0.1", port, path: options.path ?? "/api/approve", method: options.method ?? "POST", headers },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) }),
        );
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

/** A request that should be accepted: the token, the right Host, JSON, and the proposal task's id. */
const approving = (
  server: { port: number; token: string },
  proposalTask: string,
  changes: Parameters<typeof send>[1] = {},
) =>
  send(server.port, {
    body: JSON.stringify({ proposalTask }),
    ...changes,
    headers: {
      host: `127.0.0.1:${server.port}`,
      "content-type": "application/json",
      "x-approval-token": server.token,
      ...changes.headers,
    },
  });

const approvals = async (board: Board) => (await board.listAllPosts()).filter((p) => p.author === "engineer");

describe("the approval token", () => {
  it("is a long random string, and different for each server", async () => {
    const a = await start();
    const b = await start();

    expect(a.token).toMatch(/^[0-9a-f]{32,}$/);
    expect(b.token).toMatch(/^[0-9a-f]{32,}$/);
    expect(a.token).not.toBe(b.token);
  });

  it("is not given away by any page of the server", async () => {
    const server = await start();
    for (const path of ["/", "/api/board", "/api/pods", "/api/run"]) {
      const reply = await send(server.port, { method: "GET", path, headers: { host: `127.0.0.1:${server.port}` } });
      expect(reply.text).not.toContain(server.token);
    }
  });
});

describe("POST /api/approve", () => {
  it("records the engineer's approval of a proposal the reviewer passed", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    const reply = await approving(server, id);

    expect(reply.status).toBe(200);
    expect(reply.json()).toEqual({ approved: true });
    expect(await approvals(server.board)).toHaveLength(1);
    const [status] = proposalStatuses(await server.board.listAllTasks(), await server.board.listAllPosts(), "minikube");
    expect(status).toMatchObject({ id, state: "approved" });
  });

  it("posts the approval as the engineer, for that proposal's task", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    await approving(server, id);

    expect(await approvals(server.board)).toMatchObject([{ author: "engineer", type: "decision", taskId: id }]);
  });

  it("does not send the command back, and does not run anything", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    const reply = await approving(server, id);

    expect(reply.text).not.toMatch(/kubectl|set resources/);
  });

  it("answers the same, and posts nothing more, when the proposal is approved again", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    const first = await approving(server, id);
    const second = await approving(server, id);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json()).toEqual({ approved: true });
    expect(await approvals(server.board)).toHaveLength(1);
  });

  it("refuses a proposal the reviewer blocked, and says so", async () => {
    const server = await start();
    const id = await proposalWith(server.board, block);

    const reply = await approving(server, id);

    expect(reply.status).toBe(409);
    expect(reply.json().error).toMatch(/block/i);
    expect(await approvals(server.board)).toEqual([]);
  });

  it("refuses a proposal the reviewer has not looked at yet, and says so", async () => {
    const server = await start();
    const id = await proposalWith(server.board);

    const reply = await approving(server, id);

    expect(reply.status).toBe(409);
    expect(reply.json().error).toMatch(/review/i);
    expect(await approvals(server.board)).toEqual([]);
  });

  it("refuses a manual proposal: it has no command, so there is nothing to approve", async () => {
    const server = await start();
    const id = await proposalWith(server.board, undefined, manual);

    const reply = await approving(server, id);

    expect(reply.status).toBe(409);
    expect(await approvals(server.board)).toEqual([]);
  });

  it.each([
    ["an id nobody has", "nope"],
    ["an empty id", ""],
  ])("answers 404 for %s", async (_what, id) => {
    const server = await start();
    await proposalWith(server.board, ok);

    expect((await approving(server, id)).status).toBe(404);
    expect(await approvals(server.board)).toEqual([]);
  });

  it("answers 404 for the id of a task that is not a proposal", async () => {
    const server = await start();
    await proposalWith(server.board, ok);
    const logs = await server.board.addTask("triage", "Namespace: shop, Pod: p-5d4c8b7f9-aaaaa", "logs");

    expect((await approving(server, logs)).status).toBe(404);
    expect(await approvals(server.board)).toEqual([]);
  });

  it("approves only the proposal it was asked about", async () => {
    const server = await start();
    const first = await proposalWith(server.board, ok);
    await proposalWith(server.board, ok);

    await approving(server, first);

    const states = proposalStatuses(
      await server.board.listAllTasks(),
      await server.board.listAllPosts(),
      "minikube",
    ).map((s) => s.state);
    expect(states).toEqual(["approved", "ready"]);
  });
});

describe("POST /api/approve: who may ask", () => {
  it.each([
    ["no token", undefined],
    ["a wrong token", "0".repeat(32)],
    ["an empty token", ""],
  ])("answers 403 with %s, and posts nothing", async (_what, token) => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    const reply = await approving(server, id, { headers: { "x-approval-token": token } });

    expect(reply.status).toBe(403);
    expect(await approvals(server.board)).toEqual([]);
  });

  it("takes the token from its header only, not from the address or the body", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    const inAddress = await approving(server, id, {
      path: `/api/approve?token=${server.token}`,
      headers: { "x-approval-token": undefined },
    });
    const inBody = await approving(server, id, {
      body: JSON.stringify({ proposalTask: id, token: server.token }),
      headers: { "x-approval-token": undefined },
    });

    expect(inAddress.status).toBe(403);
    expect(inBody.status).toBe(403);
    expect(await approvals(server.board)).toEqual([]);
  });

  it("answers 403 when the Host is not the server's own, even with the token, as in a DNS rebinding attack", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    for (const host of ["evil.example", `evil.example:${server.port}`, "127.0.0.1:9"]) {
      const reply = await approving(server, id, { headers: { host } });
      expect(reply.status).toBe(403);
    }
    expect(await approvals(server.board)).toEqual([]);
  });

  it("answers 403 when there is no Host at all, as in a bare HTTP/1.0 request", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);
    const body = JSON.stringify({ proposalTask: id });

    const text = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(server.port, "127.0.0.1", () => {
        socket.write(
          `POST /api/approve HTTP/1.0\r\nContent-Type: application/json\r\nX-Approval-Token: ${server.token}\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
        );
      });
      let received = "";
      socket.on("data", (chunk) => (received += chunk));
      socket.on("end", () => resolve(received));
      socket.on("error", reject);
    });

    expect(text).toMatch(/^HTTP\/1\.[01] 403/);
    expect(await approvals(server.board)).toEqual([]);
  });

  it.each(["127.0.0.1", "localhost"])("accepts the Host %s with the right port", async (name) => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    const reply = await approving(server, id, { headers: { host: `${name}:${server.port}` } });

    expect(reply.status).toBe(200);
  });

  it("answers 403 when the Origin is another site's, even with the token", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    for (const origin of ["http://evil.example", "https://127.0.0.1", `http://127.0.0.1:${server.port + 1}`, "null"]) {
      const reply = await approving(server, id, { headers: { origin } });
      expect(reply.status).toBe(403);
    }
    expect(await approvals(server.board)).toEqual([]);
  });

  it("accepts the page's own Origin, and a request with none, as from curl", async () => {
    const server = await start();
    const first = await proposalWith(server.board, ok);
    const second = await proposalWith(server.board, ok);

    expect((await approving(server, first, { headers: { origin: `http://127.0.0.1:${server.port}` } })).status).toBe(
      200,
    );
    expect((await approving(server, second)).status).toBe(200);
  });

  it("sends no header that lets another site read the answer", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    for (const reply of [
      await approving(server, id),
      await approving(server, id, { headers: { "x-approval-token": undefined } }),
    ]) {
      expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
      expect(reply.headers["access-control-allow-credentials"]).toBeUndefined();
    }
  });
});

describe("POST /api/approve: what it accepts", () => {
  it.each(["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", ""])(
    "answers 415 for the content type %j: a form on another site cannot send JSON",
    async (type) => {
      const server = await start();
      const id = await proposalWith(server.board, ok);

      const reply = await approving(server, id, { headers: { "content-type": type } });

      expect(reply.status).toBe(415);
      expect(await approvals(server.board)).toEqual([]);
    },
  );

  it("accepts JSON with a charset", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    expect(
      (await approving(server, id, { headers: { "content-type": "application/json; charset=utf-8" } })).status,
    ).toBe(200);
  });

  it.each([
    ["not JSON", "approve it"],
    ["an empty body", ""],
    ["a list", "[]"],
    ["no id", "{}"],
    ["an id that is not text", '{"proposalTask": 5}'],
    ["an extra field", '{"proposalTask": "x", "command": "kubectl delete ns shop"}'],
  ])("answers 400 for %s", async (_what, body) => {
    const server = await start();
    await proposalWith(server.board, ok);

    const reply = await approving(server, "ignored", { body });

    expect(reply.status).toBe(400);
    expect(await approvals(server.board)).toEqual([]);
  });

  it("answers 413 for a body that is too large", async () => {
    const server = await start();
    const id = await proposalWith(server.board, ok);

    const reply = await approving(server, id, { body: JSON.stringify({ proposalTask: "x".repeat(5000) }) });

    expect(reply.status).toBe(413);
    expect(await approvals(server.board)).toEqual([]);
  });

  it("checks who is asking before it reads or judges anything: a wrong token gets 403 even for a bad body", async () => {
    const server = await start();

    const reply = await approving(server, "x", { body: "not json", headers: { "x-approval-token": "wrong" } });

    expect(reply.status).toBe(403);
  });
});

describe("the approval endpoint and the rest of the server", () => {
  it("answers 405 to any other method on /api/approve", async () => {
    const server = await start();
    for (const method of ["GET", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"]) {
      const reply = await send(server.port, {
        method,
        headers: { host: `127.0.0.1:${server.port}`, "x-approval-token": server.token },
      });
      expect(reply.status).toBe(405);
    }
  });

  it("still answers 405 to a POST on every other path: the view reads", async () => {
    const server = await start();
    for (const path of ["/", "/api/board", "/api/pods", "/api/run", "/api/other"]) {
      const reply = await send(server.port, {
        method: "POST",
        path,
        headers: {
          host: `127.0.0.1:${server.port}`,
          "content-type": "application/json",
          "x-approval-token": server.token,
        },
        body: "{}",
      });
      expect(reply.status).toBe(405);
    }
  });

  it("keeps running after a request it refuses", async () => {
    const server = await start();
    await approving(server, "x", { headers: { "x-approval-token": "wrong" } });
    await approving(server, "x", { body: "not json" });

    const reply = await send(server.port, {
      method: "GET",
      path: "/api/run",
      headers: { host: `127.0.0.1:${server.port}` },
    });
    expect(reply.status).toBe(200);
  });
});

// The page reads each pod's proposal from /api/pods. The command is worked out when it is asked for, and only for a proposal
// that is approved, so it is never stored on the board and never shown early.
describe("GET /api/pods: the proposal of a pod", () => {
  const podHeader = "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9";
  const triageText = `${podHeader}, phase: Running, owner: Deployment/recommender, container: app, state: waiting, reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 9`;

  /** The pod's triage task, closed with a finding, so the pod has a card for the proposal to attach to. */
  async function podWithCard(board: Board) {
    const id = await board.addTask("triage", triageText, "logs");
    await board.claimTask("logs", id);
    await board.addPost(
      "logs",
      "finding",
      "Cause: killed for exceeding its memory limit\nNot visible: the limit",
      "reason OOMKilled",
      id,
    );
    await board.completeTask("logs", id);
  }

  type Proposals = { pods: { pod: string; proposal?: Record<string, unknown> }[] };
  const proposalOf = async (server: Awaited<ReturnType<typeof start>>) => {
    const reply = await send(server.port, {
      method: "GET",
      path: "/api/pods",
      headers: { host: `127.0.0.1:${server.port}` },
    });
    return { text: reply.text, proposal: (reply.json() as unknown as Proposals).pods[0]?.proposal };
  };

  it("has none for a pod the remediator has not proposed anything for", async () => {
    const server = await start();
    await podWithCard(server.board);

    expect((await proposalOf(server)).proposal).toBeUndefined();
  });

  it("shows a proposal that is waiting for the reviewer: not approvable, no command", async () => {
    const server = await start();
    await podWithCard(server.board);
    const id = await proposalWith(server.board);

    const { proposal } = await proposalOf(server);

    expect(proposal).toMatchObject({ id, state: "awaiting_review", canApprove: false });
    expect(proposal).not.toHaveProperty("command");
  });

  it("shows a proposal the reviewer passed as ready: approvable, no command yet", async () => {
    const server = await start();
    await podWithCard(server.board);
    await proposalWith(server.board, ok);

    const { proposal } = await proposalOf(server);

    expect(proposal).toMatchObject({ state: "ready", canApprove: true, review: { verdict: "ok" } });
    expect(proposal).not.toHaveProperty("command");
  });

  it("shows a blocked proposal with the reviewer's reasons: not approvable", async () => {
    const server = await start();
    await podWithCard(server.board);
    await proposalWith(server.board, block);

    const { proposal } = await proposalOf(server);

    expect(proposal).toMatchObject({
      state: "blocked",
      canApprove: false,
      review: { verdict: "block", reasons: block.reasons },
    });
    expect(proposal).not.toHaveProperty("command");
  });

  it("shows a manual proposal as one with nothing to run", async () => {
    const server = await start();
    await podWithCard(server.board);
    await proposalWith(server.board, undefined, manual);

    const { proposal } = await proposalOf(server);

    expect(proposal).toMatchObject({ state: "manual", canApprove: false });
    expect(proposal).not.toHaveProperty("command");
  });

  it("gives the command once the engineer has approved, for the run's own context, and not before", async () => {
    const server = await start();
    await podWithCard(server.board);
    const id = await proposalWith(server.board, ok);
    expect((await proposalOf(server)).proposal).not.toHaveProperty("command");

    await approving(server, id);

    const { proposal } = await proposalOf(server);
    expect(proposal).toMatchObject({
      state: "approved",
      canApprove: false,
      command: "kubectl --context minikube -n shop set resources deployment/recommender -c app --limits=memory=256Mi",
    });
  });

  it("never shows a command anywhere before the approval: not in the pods, the board or the run", async () => {
    const server = await start();
    await podWithCard(server.board);
    await proposalWith(server.board, ok);

    for (const path of ["/api/pods", "/api/board", "/api/run"]) {
      const reply = await send(server.port, { method: "GET", path, headers: { host: `127.0.0.1:${server.port}` } });
      expect(reply.text).not.toMatch(/kubectl|set resources/);
    }
  });

  it("never puts the command on the board, even after the approval: it is worked out when it is asked for", async () => {
    const server = await start();
    await podWithCard(server.board);
    const id = await proposalWith(server.board, ok);

    await approving(server, id);

    const reply = await send(server.port, {
      method: "GET",
      path: "/api/board",
      headers: { host: `127.0.0.1:${server.port}` },
    });
    expect(reply.text).not.toMatch(/kubectl|set resources/);
  });

  it("counts the proposal's and the verdict's tasks among the pod's tasks, as proposal and review, with no finding in them", async () => {
    const server = await start();
    await podWithCard(server.board);
    await proposalWith(server.board, ok);

    const reply = await send(server.port, {
      method: "GET",
      path: "/api/pods",
      headers: { host: `127.0.0.1:${server.port}` },
    });
    const { pods } = reply.json() as unknown as { pods: { tasks: { agent: string; kind: string }[] }[] };

    expect(pods[0]!.tasks.map((t) => [t.agent, t.kind])).toEqual([
      ["logs", "finding"],
      ["remediator", "proposal"],
      ["reviewer", "review"],
    ]);
  });
});

// A saved run can be shown again with --replay. Its board is read-only, so nothing in it can be approved: the page says
// so, and the server refuses, with a message that says why, instead of failing on a write.
describe("a saved run that is shown again", () => {
  /** A run saved to a file, with a proposal the reviewer passed, then opened read-only. */
  async function replayed() {
    const path = join(mkdtempSync(join(tmpdir(), "war-room-replay-")), "run.db");
    const live = createSqliteBoard(path);
    const id = await proposalWith(live, ok);
    const podTask = await live.addTask(
      "triage",
      "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, phase: Running, owner: Deployment/recommender, container: app, state: waiting, reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 9",
      "logs",
    );
    await live.claimTask("logs", podTask);
    await live.addPost("logs", "finding", "Cause: killed\nNot visible: the limit", "reason OOMKilled", podTask);
    await live.completeTask("logs", podTask);
    live.close();

    const board = createSqliteBoard(path, { readOnly: true });
    closers.push(async () => board.close());
    const server = await startViewServer(board, 0, { context: "minikube", model: "qwen3.5:9b" });
    closers.push(server.close);
    return { id, server, port: Number(new URL(server.url).port) };
  }

  it("shows the proposal, but as one that cannot be approved, and says why", async () => {
    const { server, port } = await replayed();
    const reply = await send(port, { method: "GET", path: "/api/pods", headers: { host: `127.0.0.1:${port}` } });
    const { pods } = reply.json() as unknown as {
      pods: { proposal?: { state: string; canApprove: boolean; note: string } }[];
    };

    expect(pods[0]!.proposal).toMatchObject({ state: "ready", canApprove: false });
    expect(pods[0]!.proposal!.note).toMatch(/read-only|saved run/i);
    expect(server.token).toBeTruthy();
  });

  it("refuses to approve, with 409 and a message that says it is read-only, and writes nothing", async () => {
    const { id, server, port } = await replayed();

    const reply = await approving({ port, token: server.token }, id);

    expect(reply.status).toBe(409);
    expect(reply.json().error).toMatch(/read-only|saved run/i);
  });

  it("still checks who is asking first: a wrong token gets 403, not the read-only message", async () => {
    const { id, port } = await replayed();

    const reply = await approving({ port, token: "wrong" }, id);

    expect(reply.status).toBe(403);
  });
});
