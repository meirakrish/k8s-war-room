import { describe, expect, it } from "vitest";
import { lookupQuery, removeInternalNames } from "../src/web/lookup.ts";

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

// The search text leaves the machine for a search engine, so it must not carry names that only mean something inside
// the cluster. Three kinds are removed: host:port pairs, cluster DNS names and IP addresses. Nothing else is touched.
describe("removeInternalNames: host:port pairs", () => {
  it("removes the service and the port from a connection error, and tidies what is left", () => {
    expect(removeInternalNames("ERROR: could not connect to ledger-db:5432: connection refused")).toBe(
      "ERROR: could not connect to: connection refused",
    );
  });

  it.each(["redis-master:6379", "db.internal:5432", "my_host:80", "Ledger-DB:5432", "a:1"])("removes %s", (pair) => {
    const out = removeInternalNames(`dial tcp ${pair}: connect: connection refused`);
    expect(out).not.toContain(pair);
    expect(out).toContain("connect: connection refused");
  });

  it("removes a public host with its port too: the rule does not tell public from internal", () => {
    const out = removeInternalNames("dial tcp registry.example.com:443: i/o timeout");
    expect(out).not.toContain("registry.example.com");
    expect(out).not.toContain("443");
    expect(out).toContain("i/o timeout");
  });

  it("removes every pair on the line, not only the first", () => {
    const out = removeInternalNames("proxy a-svc:80 could not reach b-svc:8080");
    expect(out).not.toMatch(/a-svc|b-svc|:80/);
    expect(out).toContain("could not reach");
  });
});

describe("removeInternalNames: cluster DNS names", () => {
  it.each([
    "ledger-db.billing.svc.cluster.local",
    "ledger-db.billing.svc",
    "kubernetes.default.svc.cluster.local",
    "10-244-0-5.shop.pod.cluster.local",
    "cache.cluster.local",
  ])("removes %s", (name) => {
    const out = removeInternalNames(`lookup ${name} on 10.96.0.10:53: no such host`);
    expect(out).not.toContain(name.split(".")[0]!);
    expect(out).toContain("no such host");
  });

  it("removes a cluster DNS name together with its port", () => {
    const out = removeInternalNames("connect to ledger-db.billing.svc.cluster.local:5432 failed");
    expect(out).not.toMatch(/ledger-db|billing|5432|cluster\.local/);
    expect(out).toContain("connect to");
    expect(out).toContain("failed");
  });
});

describe("removeInternalNames: IP addresses", () => {
  it.each(["10.244.0.5", "192.168.49.2", "10.96.0.1:443", "127.0.0.1:8080"])("removes %s", (address) => {
    const out = removeInternalNames(`connect to ${address}: i/o timeout`);
    expect(out).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    expect(out).toContain("i/o timeout");
  });

  it("keeps a version number, which has too few parts to be an address", () => {
    expect(removeInternalNames("requires Kubernetes v1.37.0 or newer")).toBe("requires Kubernetes v1.37.0 or newer");
    expect(removeInternalNames("nginx 1.27.2 crashed")).toBe("nginx 1.27.2 crashed");
  });
});

describe("removeInternalNames: what it leaves alone", () => {
  it.each([
    'nginx: [emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)',
    "FATAL: DATABASE_URL is not set",
    "exit code 137",
    "listen on port 5432 failed",
    "failed at 14:59:03 with status 1",
    "pulling nginx:1.27-alpine",
    "docker.io/library/nginx:1.27-alpne: not found",
    "see github.com for details",
    "open /etc/ledger/config.yaml: no such file or directory",
    "",
  ])("does not change %j", (text) => {
    expect(removeInternalNames(text)).toBe(text);
  });

  it("does not recognise a bare service name with no port: nothing marks it as internal (a known limit)", () => {
    expect(removeInternalNames("could not resolve ledger-db")).toBe("could not resolve ledger-db");
  });

  it("does not recognise a two-part name such as ledger-db.billing: it looks like any public host (a known limit)", () => {
    expect(removeInternalNames("could not resolve ledger-db.billing")).toBe("could not resolve ledger-db.billing");
  });
});

describe("removeInternalNames: tidying", () => {
  it("leaves no double spaces, and no space before a colon or a comma", () => {
    for (const text of [
      "connect to ledger-db:5432 : refused",
      "a 10.0.0.1 b",
      "hosts x-svc:1, y-svc:2, z-svc:3 are down",
      "to ledger-db:5432, then retry",
    ]) {
      const out = removeInternalNames(text);
      expect(out).not.toMatch(/ {2}/);
      expect(out).not.toMatch(/ [:,]/);
      expect(out).toBe(out.trim());
    }
  });

  it("is the same when run twice", () => {
    const once = removeInternalNames("ERROR: could not connect to ledger-db:5432: connection refused");
    expect(removeInternalNames(once)).toBe(once);
  });
});

describe("lookupQuery: names internal to the cluster", () => {
  const ledgerTask =
    "Namespace: billing, Pod: ledger-6cdbbf88d5-zp9fq, phase: Running, container: app, state: waiting, reason: CrashLoopBackOff, last reason: Error, last exit code: 1, restart count: 6";
  const evidenceWith = (line: string) =>
    `reason CrashLoopBackOff, exit code 1, restart count 6, last log line "${line}"`;

  it("sends the error without the service and the port", () => {
    const query = lookupQuery(
      ledgerTask,
      evidenceWith("ERROR: could not connect to ledger-db:5432: connection refused"),
    );
    expect(query).toBe("ERROR: could not connect to: connection refused");
  });

  it("removes a cluster DNS name and an address from a line, and keeps the rest", () => {
    const query = lookupQuery(
      ledgerTask,
      evidenceWith("lookup ledger-db.billing.svc.cluster.local on 10.96.0.10:53: no such host"),
    );
    expect(query).toContain("no such host");
    expect(query).not.toMatch(/ledger|billing|10\.96|:53/);
  });

  it("does this before the length limit, so a long name does not use up the room", () => {
    const longHost = `${"very-long-service-name-".repeat(10)}db:5432`;
    const query = lookupQuery(ledgerTask, evidenceWith(`${longHost} refused the connection, retrying`));
    expect(query).toContain("refused the connection, retrying");
  });

  it("gives nothing to search for when the line is only internal names", () => {
    expect(lookupQuery(ledgerTask, evidenceWith("10.244.0.5:8080"))).toBeUndefined();
    expect(lookupQuery(ledgerTask, evidenceWith("ledger-db:5432"))).toBeUndefined();
  });

  it("leaves a message with nothing internal in it exactly as before", () => {
    expect(lookupQuery(gatewayTask, gatewayEvidence)).toBe(
      'nginx: [emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)',
    );
  });
});
