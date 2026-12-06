// POST /api/approve: the engineer approves a proposal the reviewer passed. The page has only ever read, so this is the one
// request that changes anything, and it is guarded. Any website open in the same browser can send a request to a page on
// localhost, so the request needs a secret that only this run's terminal link and the page know, it must say it came from
// the page itself, and it must be JSON, which a plain form on another site cannot send. Approving records the approval on the
// board. It runs nothing and never sends the command back: the command is shown by /api/pods once the proposal is approved.
import { timingSafeEqual } from "node:crypto";
import type http from "node:http";
import type { Board } from "../board/types.ts";
import { approvalToPost, proposalStatuses } from "../remediation/status.ts";

const MAX_BODY_BYTES = 1024;

export interface ApproveContext {
  board: Board;
  /** The secret of this run. */
  token: string;
  /** The port the server listens on, known once it has started. */
  port: () => number;
  /** The kubectl context of the run, for the command. */
  context: () => string;
}

/** Proposals being approved right now, so two requests at once cannot post the approval twice. */
const inFlight = new Set<string>();

function reply(
  res: http.ServerResponse,
  status: number,
  body: Record<string, unknown>,
  headers: http.OutgoingHttpHeaders = {},
): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

const sameSecret = (given: unknown, token: string): boolean => {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Reads the body, keeping no more than the limit, and says whether it was over it. */
function readBody(req: http.IncomingMessage): Promise<{ text: string; tooLarge: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on("end", () => resolve({ text: Buffer.concat(chunks).toString("utf8"), tooLarge: size > MAX_BODY_BYTES }));
    req.on("error", reject);
  });
}

export async function handleApprove(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  { board, token, port, context }: ApproveContext,
): Promise<void> {
  if (req.method !== "POST") {
    return reply(res, 405, { error: "Use POST" }, { Allow: "POST" });
  }

  // who is asking, before anything is read or judged: this server's own Host, the page's own Origin if there is one, the token
  const own = [`127.0.0.1:${port()}`, `localhost:${port()}`];
  if (!own.includes(req.headers.host ?? "")) {
    return reply(res, 403, { error: "Wrong Host" });
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !own.some((host) => origin === `http://${host}`)) {
    return reply(res, 403, { error: "Wrong Origin" });
  }
  if (!sameSecret(req.headers["x-approval-token"], token)) {
    return reply(res, 403, { error: "Missing or wrong token" });
  }

  if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) {
    return reply(res, 415, { error: "Send JSON" });
  }
  const { text, tooLarge } = await readBody(req);
  if (tooLarge) {
    return reply(res, 413, { error: "Body too large" });
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(res, 400, { error: "Body is not JSON" });
  }
  const fields = body !== null && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
  const proposalTask = (body as { proposalTask?: unknown } | null)?.proposalTask;
  if (fields.length !== 1 || fields[0] !== "proposalTask" || typeof proposalTask !== "string") {
    return reply(res, 400, { error: 'Send exactly {"proposalTask": "<id>"}' });
  }

  try {
    const status = proposalStatuses(await board.listAllTasks(), await board.listAllPosts(), context()).find(
      (candidate) => candidate.id === proposalTask,
    );
    if (!status) {
      return reply(res, 404, { error: "No such proposal" });
    }
    switch (status.state) {
      case "manual":
        return reply(res, 409, { error: "Nothing to approve: a manual proposal has no command" });
      case "awaiting_review":
        return reply(res, 409, { error: "The reviewer has not given a verdict yet" });
      case "blocked":
        return reply(res, 409, { error: `Blocked by the reviewer: ${status.review?.reasons ?? ""}` });
      case "approved":
        return reply(res, 200, { approved: true });
      case "ready": {
        if (!inFlight.has(proposalTask)) {
          inFlight.add(proposalTask);
          try {
            const post = approvalToPost(proposalTask);
            await board.addPost("engineer", post.type, post.text, post.evidence, proposalTask);
          } finally {
            inFlight.delete(proposalTask);
          }
        }
        return reply(res, 200, { approved: true });
      }
    }
  } catch {
    return reply(res, 500, { error: "Could not read the board" });
  }
}
