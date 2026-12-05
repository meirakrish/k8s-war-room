import { describe, expect, it } from "vitest";
import { lookupQuery } from "../src/web/lookup.ts";

// Task descriptions are written by Triage; evidence is what the Logs agent submitted.
const gatewayTask =
  "Namespace: shop, Pod: gateway-7fcb7889-cw562, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 4";
const gatewayEvidence = `reason CrashLoopBackOff, exit code 1, restart count 4, last log line "nginx: [emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)"`;

const checkoutTask =
  "Namespace: shop, Pod: checkout-d6466c98c-zn5qd, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 594";
const checkoutEvidence = `reason CrashLoopBackOff, exit code 1, restart count 594, last log line "FATAL: DATABASE_URL is not set"`;

const oomTask =
  "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: OOMKilled, last exit code: 137, restart count: 10";
const oomEvidence = `reason CrashLoopBackOff, last reason OOMKilled, exit code 137, restart count 10, last log line "loading model..."`;

const imagePullTask =
  "Namespace: shop, Pod: payments-5d966647dc-xvrzs, phase: Pending, container: app, state: waiting, reason: ImagePullBackOff, restart count: 0";

describe("lookupQuery", () => {
  it("returns the quoted error for an application crash", () => {
    const query = lookupQuery(gatewayTask, gatewayEvidence);
    console.log("gatewayEvidence: ", gatewayEvidence);
    console.log("query: ", query);
    expect(query).toContain("mkdir()");
    expect(query).toContain("(13: Permission denied)");
  });

  it("also returns one for a message that explains itself, since code cannot tell the difference", () => {
    expect(lookupQuery(checkoutTask, checkoutEvidence)).toContain("DATABASE_URL is not set");
  });

  it("returns undefined for OOMKilled, which its runbook already explains", () => {
    expect(lookupQuery(oomTask, oomEvidence)).toBeUndefined();
  });

  it("returns undefined for an exit code 137 even if the last reason says Error", () => {
    const task = gatewayTask.replace("last exit code: 1", "last exit code: 137");
    expect(lookupQuery(task, gatewayEvidence)).toBeUndefined();
  });

  it("returns undefined for an image pull problem, where the container never ran", () => {
    expect(lookupQuery(imagePullTask, "reason ImagePullBackOff, no logs")).toBeUndefined();
  });

  it("returns undefined when the logs could not be read, because there is nothing to search for", () => {
    const evidence = `reason CrashLoopBackOff, exit code 1, restart count 4, logs could not be read ("unable to retrieve container logs")`;
    expect(lookupQuery(gatewayTask, evidence)).toBeUndefined();
  });

  it("returns undefined when the evidence has no quoted log line", () => {
    expect(lookupQuery(gatewayTask, "reason CrashLoopBackOff, exit code 1, restart count 4")).toBeUndefined();
  });

  it("returns undefined for an empty log line", () => {
    expect(lookupQuery(gatewayTask, `exit code 1, last log line ""`)).toBeUndefined();
  });

  it("keeps the pod name and the namespace out of the query", () => {
    const evidence = `exit code 1, last log line "error in gateway-7fcb7889-cw562 in namespace shop: Permission denied"`;
    const query = lookupQuery(gatewayTask, evidence);
    expect(query).toContain("Permission denied");
    expect(query).not.toContain("gateway-7fcb7889-cw562");
  });

  it("drops a leading timestamp and process prefix from the line", () => {
    const evidence = `exit code 1, last log line "2026/12/03 14:14:59 [emerg] 1#1: mkdir() failed (13: Permission denied)"`;
    const query = lookupQuery(gatewayTask, evidence);
    expect(query).not.toContain("2026/12/03");
    expect(query).not.toContain("14:14:59");
    expect(query).not.toContain("1#1");
    expect(query).toContain("mkdir() failed (13: Permission denied)");
  });

  it("keeps the query short", () => {
    const evidence = `exit code 1, last log line "${"error ".repeat(500)}"`;
    expect(lookupQuery(gatewayTask, evidence)?.length).toBeLessThanOrEqual(200);
  });
});
