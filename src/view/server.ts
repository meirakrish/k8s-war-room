import type { Board } from "../board/types.ts";
import { randomBytes } from "node:crypto";
import { handleApprove } from "./approve.ts";
import { cookieValue, isOwnHost, sameSecret, SESSION_COOKIE, sessionCookie } from "./session.ts";
import { describeRun, type RunInfo } from "./header.ts";
import { proposalStatuses } from "../remediation/status.ts";
import { buildPodViews, summarizeScopes } from "./pods.ts";
import { addTimeline } from "./timeline.ts";
import { attachProposals, lockProposals } from "./proposals.ts";
import http from "node:http";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import path from "node:path";

const hostname = "127.0.0.1";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ViewServer {
  url: string;
  close(): Promise<void>;
  /** Tells the view about the run: its status, the agent working, what Triage found. What is not given is kept. */
  update(patch: Partial<RunInfo>): void;
  /** What is known about the run right now, as a copy. The script saves it as the run goes. */
  current(): RunInfo;
  /**
   * The secret of this run. Approving a proposal needs it, in a header. It is given only in the terminal link, and no page
   * of the server shows it.
   */
  token: string;
}

/** `info` is what is known when the run starts: the cluster context and the model. */
export const startViewServer = async (
  board: Board,
  port: number,
  info: { context: string; model: string } = { context: "", model: "" },
): Promise<ViewServer> => {
  let run: RunInfo = { ...info, startedAt: new Date().toISOString(), status: "scanning", scans: [] };
  const update = (patch: Partial<RunInfo>): void => {
    run = { ...run, ...patch };
  };

  const token = randomBytes(16).toString("hex");
  let listeningPort = port;

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      // a query is no part of the path: the link the terminal prints is /?token=...
      const pathname = (req.url ?? "").split("?")[0];
      if (pathname === "/api/approve") {
        await handleApprove(req, res, { board, token, port: () => listeningPort, context: () => run.context });
      } else if (pathname === "/" && req.method === "GET") {
        try {
          // The token in the address starts a session. A later visit with the session cookie and no token is sent back to
          // the link with it, which is what a reload is, so the page does not lose it. Only for this server's own Host.
          const own = isOwnHost(req.headers.host, listeningPort);
          const given = new URL(req.url ?? "/", "http://placeholder").searchParams.get("token");
          const hasToken = own && sameSecret(given, token);
          if (own && !hasToken && sameSecret(cookieValue(req.headers.cookie, SESSION_COOKIE), token)) {
            res.writeHead(302, { Location: `/?token=${token}`, "Cache-Control": "no-store" });
            res.end();
            return;
          }

          const filePath = path.join(__dirname, "index.html");
          const html = await fs.readFile(filePath, "utf8");
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            ...(hasToken && { "Set-Cookie": sessionCookie(token) }),
          });
          res.end(html);
        } catch (err) {
          res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
          res.end("Error loading index.html\n");
        }
      } else if (pathname === "/api/board" && req.method === "GET") {
        try {
          const tasks = await board.listAllTasks();
          const posts = await board.listAllPosts();

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ tasks, posts }));
        } catch (e) {
          res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
          res.end("Error loading board data\n");
        }
      } else if (pathname === "/api/pods" && req.method === "GET") {
        try {
          // nothing is being worked on once the run has finished, whatever tasks it last named
          const runningTaskIds = run.status === "investigating" ? run.taskIds : undefined;
          const tasks = await board.listAllTasks();
          const posts = await board.listAllPosts();
          // a proposal is shown on its pod's card, and its command is worked out here, only for an approved one
          const attached = attachProposals(
            buildPodViews(tasks, posts, { runningTaskIds }),
            proposalStatuses(tasks, posts, run.context),
          );
          // a saved run, shown again, cannot be approved
          const shown = board.readOnly ? lockProposals(attached) : attached;
          const pods = shown.map((pod) => addTimeline(pod, { finished: run.status === "finished" }));
          const scopes = summarizeScopes(
            pods,
            run.scans.map((scan) => scan.namespace),
          );

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ pods, scopes }));
        } catch (e) {
          res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
          res.end("Error loading pod data\n");
        }
      } else if (pathname === "/api/run" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ run, header: describeRun(run) }));
      } else if (req.method && req.method !== "GET") {
        res.writeHead(405, { "Content-Type": "text/plain" });
        res.end("Not Allowed\n");
      } else {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not Found\n");
      }
    });

    server.on("error", (err) => {
      return reject(err);
    });

    server.listen(port, hostname, () => {
      const addressObj = server.address();

      if (!addressObj) {
        return reject("Server failed to start");
      }

      if (typeof addressObj === "string") {
        return reject("Server failed to start");
      }

      listeningPort = addressObj.port;
      const close = () =>
        new Promise<void>((done) => {
          server.close(() => done()); // no new connections; `done` runs once the open ones have ended
          server.closeAllConnections(); // end the open ones now, so we do not wait for the browser to hang up
        });
      return resolve({
        url: `http://${addressObj.address}:${addressObj.port}`,
        close,
        update,
        token,
        current: () => structuredClone(run),
      });
    });
  });
};
