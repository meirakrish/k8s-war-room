import { describe, expect, it } from "vitest";
import { createLookupTask, lookupTaskDescription, queryFromLookupTask } from "../src/agents/lookup.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import { lookupQuery } from "../src/web/lookup.ts";

const namespace = "shop";
const pod = "gateway-7fcb7889-cw562";
const query = 'nginx: [emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)';

describe("lookupTaskDescription", () => {
  it("names the namespace and the pod, in the same form Triage uses, and holds the query", () => {
    const description = lookupTaskDescription(namespace, pod, query);
    expect(description).toContain(`Namespace: ${namespace}, Pod: ${pod}`);
    expect(description).toContain(query);
  });
});

describe("queryFromLookupTask", () => {
  it("gives back the query that lookupTaskDescription was given", () => {
    expect(queryFromLookupTask(lookupTaskDescription(namespace, pod, query))).toBe(query);
  });

  it("gives back a query that has colons, quotes and brackets in it, unchanged", () => {
    const odd = `error: [warn] "a: b" (13: denied) this error: again`;
    expect(queryFromLookupTask(lookupTaskDescription(namespace, pod, odd))).toBe(odd);
  });

  it("does not take the namespace as part of the query", () => {
    expect(queryFromLookupTask(lookupTaskDescription("billing-eu", pod, query))).not.toContain("billing-eu");
  });

  it("does not take the pod name as part of the query", () => {
    expect(queryFromLookupTask(lookupTaskDescription(namespace, pod, query))).not.toContain(pod);
  });

  it("returns undefined for a task that is not a lookup, such as one written by Triage", () => {
    const triageTask = `Namespace: shop, Pod: ${pod}, phase: Running, reason: CrashLoopBackOff, last reason: Error`;
    expect(queryFromLookupTask(triageTask)).toBeUndefined();
  });

  it("returns undefined for an empty description", () => {
    expect(queryFromLookupTask("")).toBeUndefined();
  });

  it("returns undefined when the query part is empty", () => {
    expect(queryFromLookupTask(lookupTaskDescription(namespace, pod, ""))).toBeUndefined();
  });
});

describe("a task made by createLookupTask", () => {
  it("can be read back with queryFromLookupTask, and gives the query lookupQuery found", async () => {
    const description =
      "Namespace: shop, Pod: gateway-7fcb7889-cw562, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 4";
    const evidence = `reason CrashLoopBackOff, exit code 1, restart count 4, last log line "${query}"`;

    const board = createMemoryBoard();
    const id = await board.addTask("triage", description, "logs");
    await board.claimTask("logs", id);
    await board.addPost("logs", "finding", "Cause: x\nNot visible: y", evidence, id);
    await board.completeTask("logs", id);
    const closed = (await board.listAllTasks()).find((t) => t.id === id)!;

    await createLookupTask(board, closed);

    const [web] = await board.listOpenTasks("web");
    expect(queryFromLookupTask(web!.description)).toBe(lookupQuery(description, evidence));
  });
});
