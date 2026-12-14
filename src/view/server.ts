import type { Board } from "../board/types.ts";
import type { Skill } from "../skills/loader.ts";
import { describeTeam } from "../agents/team.ts";
import { describeRun, type RunInfo } from "./header.ts";
import { proposalStatuses } from "../remediation/status.ts";
import { buildPodViews, summarizeScopes } from "./pods.ts";
import { addTimeline } from "./timeline.ts";
import { attachProposals } from "./proposals.ts";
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
}

/** `info` is what is known when the run starts: the cluster context and the model. `skills` are listed on the page. */
export const startViewServer = async (
  board: Board,
  port: number,
  info: { context: string; model: string } = { context: "", model: "" },
  skills: readonly Skill[] = [],
  /** Checks the cluster again. Left out for a saved run, and then the page offers no rescan. */
  onRescan?: () => void,
): Promise<ViewServer> => {
  let run: RunInfo = { ...info, startedAt: new Date().toISOString(), status: "scanning", scans: [] };
  const update = (patch: Partial<RunInfo>): void => {
    run = { ...run, ...patch };
  };

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      // a query is no part of the path
      const pathname = (req.url ?? "").split("?")[0];
      if (pathname === "/" && req.method === "GET") {
        try {
          const filePath = path.join(__dirname, "index.html");
          const html = await fs.readFile(filePath, "utf8");
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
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
          // a proposal is shown on its pod's card, and its command is worked out here, only for one the reviewer passed
          const attached = attachProposals(
            buildPodViews(tasks, posts, { runningTaskIds }),
            proposalStatuses(tasks, posts, run.context),
          );
          const pods = attached.map((pod) => {
            const containers = pod.owner && run.workloads?.[`${pod.namespace}/${pod.owner.name}`];
            const told = addTimeline(pod, {
              finished: run.status === "finished",
              stopped: run.stopRequested === true,
            });
            const startedAt = run.podStarts?.[`${pod.namespace}/${pod.pod}`];
            return { ...told, ...(containers && { containers }), ...(startedAt && { startedAt }) };
          });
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
      } else if (pathname === "/api/skills" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ skills }));
      } else if (pathname === "/api/team" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(describeTeam()));
      } else if (pathname === "/api/run" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ run, header: describeRun(run), canRescan: onRescan !== undefined }));
      } else if ((pathname === "/api/rescan" || pathname === "/api/stop") && req.method === "POST" && onRescan) {
        // The requests that make the script do something, so another web page must not be able to send them. A page of
        // another origin cannot add this header without asking first, which is never allowed, and the Host check stops a
        // name of its own that it has pointed at this address.
        const action = pathname.slice("/api/".length);
        const { port: own } = server.address() as { port: number };
        const hosts = [`${hostname}:${own}`, `localhost:${own}`];
        const reply = (status: number, text: string) => {
          res.writeHead(status, { "Content-Type": "text/plain" });
          res.end(text + "\n");
        };
        if (req.headers["x-war-room"] !== action || !hosts.includes(req.headers.host ?? "")) {
          reply(403, "Forbidden");
        } else if (action === "stop") {
          if (run.status === "finished") return reply(409, "Nothing is running");
          run = { ...run, stopRequested: true };
          reply(202, "Stopping");
        } else if (run.status !== "finished") {
          reply(409, "A check is already running");
        } else {
          // reset before answering, so a second click finds a run that is not finished
          run = { ...info, startedAt: new Date().toISOString(), status: "scanning", scans: [] };
          reply(202, "Rescanning");
          onRescan();
        }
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

      const close = () =>
        new Promise<void>((done) => {
          server.close(() => done()); // no new connections; `done` runs once the open ones have ended
          server.closeAllConnections(); // end the open ones now, so we do not wait for the browser to hang up
        });
      return resolve({
        url: `http://${addressObj.address}:${addressObj.port}`,
        close,
        update,
        current: () => structuredClone(run),
      });
    });
  });
};
