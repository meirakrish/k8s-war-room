// Shows a saved run again: the same page and the same address for the header, with no agents, no cluster and no model, on
// a board opened for reading only, so nothing in it can be changed.
import { readRunInfo, type RunInfo } from "../board/runs.ts";
import { createSqliteBoard } from "../board/sqlite.ts";
import type { Skill } from "../skills/loader.ts";
import type { RunInfo as ViewRunInfo } from "./header.ts";
import { startViewServer, type ViewServer } from "./server.ts";

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** What the script saved about the run, kept only where it is of the kind the page expects. The rest is ignored. */
function savedInfo(info: RunInfo | undefined): Partial<ViewRunInfo> {
  return {
    ...(text(info?.startedAt) && { startedAt: text(info?.startedAt) }),
    ...(Array.isArray(info?.scans) && { scans: info.scans as ViewRunInfo["scans"] }),
    ...(isObject(info?.workloads) && { workloads: info.workloads as unknown as ViewRunInfo["workloads"] }),
    ...(isObject(info?.podStarts) && { podStarts: info.podStarts as Record<string, string> }),
    ...(isObject(info?.cluster) && { cluster: info.cluster as unknown as ViewRunInfo["cluster"] }),
  };
}

/**
 * Starts the view on a saved run. The run is shown as finished whatever state it was saved in, with nobody working on
 * anything. Throws if the file is not there, or is not a board.
 */
export async function startReplay(
  file: string,
  options: { port: number; skills?: readonly Skill[] },
): Promise<ViewServer> {
  const board = createSqliteBoard(file, { readOnly: true });
  try {
    const info = readRunInfo(file);
    const view = await startViewServer(
      board,
      options.port,
      { context: text(info?.context) ?? "", model: text(info?.model) ?? "" },
      options.skills,
    );
    view.update({ ...savedInfo(info), status: "finished", agent: undefined, taskIds: undefined });
    return { ...view, close: async () => (await view.close(), board.close()) };
  } catch (error) {
    board.close();
    throw error;
  }
}
