import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRunBoard, saveRunInfo } from "../src/board/runs.ts";
import { startReplay } from "../src/view/replay.ts";

// A saved run can be shown again: the same page, with no agents, no cluster and no model, on a board opened for reading only.
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const podText =
  "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, phase: Running, owner: Deployment/recommender, container: app, state: waiting, reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 9";

/** A run that was saved: a finished investigation of one pod, and what the script knew about the run. */
async function savedRun(
  info: Record<string, unknown> | null = {
    context: "staging",
    model: "qwen3.5:9b",
    startedAt: "2026-12-05T10:00:00.000Z",
    status: "investigating",
    agent: "logs",
    taskIds: ["gone"],
    scans: [{ namespace: "shop", pods: 6, unhealthy: 4 }],
    cluster: { version: "v1.37.0", nodes: [{ name: "minikube", roles: ["control-plane"], ready: true }], problems: [] },
  },
) {
  const { board, path } = createRunBoard(await mkdtemp(join(tmpdir(), "war-room-replay-")));
  const id = await board.addTask("triage", podText, "logs");
  await board.claimTask("logs", id);
  await board.addPost(
    "logs",
    "finding",
    "Cause: killed for exceeding its limit\nNot visible: the limit",
    "reason OOMKilled",
    id,
  );
  await board.completeTask("logs", id);
  board.close();
  if (info) saveRunInfo(path, info);
  return path;
}

async function replay(path: string) {
  const view = await startReplay(path, { port: 0 });
  closers.push(view.close);
  return { view, at: (p: string) => new URL(p, view.url) };
}

describe("startReplay", () => {
  it("shows the pods of the saved run", async () => {
    const { at } = await replay(await savedRun());

    const { pods } = (await (await fetch(at("/api/pods"))).json()) as {
      pods: { pod: string; tasks: { kind: string }[] }[];
    };

    expect(pods).toHaveLength(1);
    expect(pods[0]).toMatchObject({ pod: "recommender-5c5b6ccfbc-9h2j9" });
    expect(pods[0]!.tasks[0]).toMatchObject({ kind: "finding" });
  });

  it("says the run is finished, whatever state it was saved in, and names no agent or task as working", async () => {
    const { view } = await replay(await savedRun());

    expect(view.current()).toMatchObject({ status: "finished" });
    expect(view.current().agent).toBeUndefined();
    expect(view.current().taskIds).toBeUndefined();
  });

  it("takes the context, the model, the start time, the namespaces and the cluster from what was saved", async () => {
    const { view } = await replay(await savedRun());

    expect(view.current()).toMatchObject({
      context: "staging",
      model: "qwen3.5:9b",
      startedAt: "2026-12-05T10:00:00.000Z",
      scans: [{ namespace: "shop", pods: 6, unhealthy: 4 }],
      cluster: { version: "v1.37.0" },
    });
  });

  it("shows the same page and the same address for the header as a live run", async () => {
    const { at } = await replay(await savedRun());

    const { header } = (await (await fetch(at("/api/run"))).json()) as {
      header: { headline: string; state: string; checked: string };
    };

    expect(header.headline).toContain("staging");
    expect(header.state).toMatch(/finished/i);
    expect(header.checked).toBe("6 pods checked, 4 unhealthy");
  });

  it("works for a run that saved no information, with what the board itself shows", async () => {
    const { view, at } = await replay(await savedRun(null));

    expect(view.current()).toMatchObject({ status: "finished", scans: [] });
    expect((await fetch(at("/api/pods"))).status).toBe(200);
  });

  it("ignores saved information it does not understand, instead of failing", async () => {
    const { view } = await replay(await savedRun({ context: 5, scans: "none", cluster: 7, startedAt: false }));

    expect(view.current()).toMatchObject({ status: "finished", scans: [] });
  });

  it("opens the board for reading only, so nothing in it can be changed", async () => {
    const { view } = await replay(await savedRun());

    // an approval needs the token, then a board that can be written: this one cannot
    const reply = await fetch(new URL("/api/approve", view.url), {
      method: "POST",
      headers: { "content-type": "application/json", "x-approval-token": view.token },
      body: JSON.stringify({ proposalTask: "x" }),
    });
    expect([404, 409]).toContain(reply.status);
  });

  it("fails clearly for a file that is not there, and makes no file", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "war-room-replay-")), "nope.db");

    await expect(startReplay(path, { port: 0 })).rejects.toThrow();
  });

  it("fails clearly for a file that is not a run", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "war-room-replay-")), "notes.db");
    (await import("node:fs")).writeFileSync(path, "not a database");

    await expect(startReplay(path, { port: 0 })).rejects.toThrow(/not a board/);
  });

  it("does not change the saved file", async () => {
    const path = await savedRun();
    const { view, at } = await replay(path);
    await fetch(at("/api/pods"));
    await view.close();
    closers.length = 0;

    const again = await startReplay(path, { port: 0 });
    closers.push(again.close);
    const { pods } = (await (await fetch(new URL("/api/pods", again.url))).json()) as { pods: unknown[] };
    expect(pods).toHaveLength(1);
  });
});
