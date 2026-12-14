import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eventsTool, listPodsTool, namespaceSchema, podLogsTool, podNameSchema } from "../src/k8s/tools.ts";
// Tip: a fake `kubectl` on PATH (see test/kubectl.test.ts) can print test/fixtures/pods-shop.json.

describe("namespaceSchema", () => {
  it.each(["shop", "kube-system", "team-a1", "a", "9", "0a", "a--b", "a".repeat(63)])("accepts %j", (name) => {
    expect(namespaceSchema.safeParse(name).success).toBe(true);
  });

  it.each([
    ["uppercase", "Shop"],
    ["starts with a dash", "-A"],
    ["a flag", "--all-namespaces"],
    ["a space and a semicolon", "shop; ls"],
    ["a trailing dash", "shop-"],
    ["an empty string", ""],
    ["too long (64 characters)", "a".repeat(64)],
    ["an underscore", "my_shop"],
    ["a dot", "a.b"],
    ["a trailing newline", "shop\n"],
    ["a non-ASCII letter", "é"],
    ["a semicolon at the end", "shop;"],
    ["an underscore at the end", "shop_"],
    ["a dot at the end", "shop."],
    ["an exclamation mark at the end", "shop!"],
  ])("rejects %s", (_why, name) => {
    expect(namespaceSchema.safeParse(name).success).toBe(false);
  });
});

describe("podNameSchema", () => {
  it("answers quickly even for a long invalid name (no catastrophic backtracking)", () => {
    const start = Date.now();
    expect(podNameSchema.safeParse("a".repeat(40) + "!").success).toBe(false);
    expect(Date.now() - start).toBeLessThan(100);
  });

  it.each([
    "checkout-d6466c98c-zn5qd",
    "frontend-1",
    "a",
    "9",
    "my.pod",
    "a.b-c.d",
    "a--b",
    "ab--c",
    "pod-a--1",
    "a".repeat(253),
  ])("accepts %j", (name) => {
    expect(podNameSchema.safeParse(name).success).toBe(true);
  });

  it.each([
    ["a flag", "-f"],
    ["a long flag", "--all-containers"],
    ["uppercase", "Pod"],
    ["a space and a semicolon", "pod; ls"],
    ["a leading dash", "-pod"],
    ["a trailing dash", "pod-"],
    ["a leading dot", ".pod"],
    ["a trailing dot", "pod."],
    ["two dots in a row", "a..b"],
    ["a dash right after a dot", "a.-b"],
    ["an empty string", ""],
    ["too long (254 characters)", "a".repeat(254)],
    ["an underscore", "my_pod"],
    ["a trailing newline", "pod\n"],
    ["a non-ASCII letter", "é"],
  ])("rejects %s", (_why, name) => {
    expect(podNameSchema.safeParse(name).success).toBe(false);
  });
});

/** Puts a fake `kubectl` first in PATH, running the given shell script. Returns the folder it lives in. */
async function useFakeKubectl(script: string) {
  const dir = await mkdtemp(join(tmpdir(), "fake-kubectl-"));
  await writeFile(join(dir, "kubectl"), `#!/bin/sh\n${script}\n`);
  await chmod(join(dir, "kubectl"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  return dir;
}

/** Like useFakeKubectl, for a pod with one container named "app": the container list is answered, the script answers the rest. */
const useFakeLogs = (script: string) => useFakeKubectl(`case "$*" in *"get pod"*) echo "app";; *) ${script};; esac`);

describe("list_pods tool", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("has the name list_pods and a description for the model", () => {
    const tool = listPodsTool({ context: "war-room" });

    expect(tool.name).toBe("list_pods");
    // the model reads the description to decide when to call the tool, so it must say something
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it("runs `kubectl get pods -n <namespace> -o json` with the given context and returns the summary as JSON text", async () => {
    // a fake kubectl that records its arguments and prints the pods captured from the real cluster
    const podsFixture = new URL("./fixtures/pods-shop.json", import.meta.url).pathname;
    const dir = await useFakeKubectl(`echo "$@" > "$(dirname "$0")/args"; cat "${podsFixture}"`);
    const tool = listPodsTool({ context: "war-room" });

    const text = String(await tool.invoke({ namespace: "shop" }));

    expect(readFileSync(join(dir, "args"), "utf8").trim()).toBe("--context war-room get pods -n shop -o json");
    expect(JSON.parse(text)).toHaveLength(5);
    expect(text).toContain("OOMKilled");
  });

  it.each(["-A", "--all-namespaces", "shop; ls", "Shop", ""])(
    "rejects the namespace %j without running kubectl",
    async (namespace) => {
      // a fake kubectl that leaves a marker file if it is ever run
      const dir = await useFakeKubectl(`touch "$(dirname "$0")/was-run"`);
      const tool = listPodsTool({ context: "war-room" });

      await expect(tool.invoke({ namespace })).rejects.toThrow();
      expect(existsSync(join(dir, "was-run"))).toBe(false);
    },
  );
  it("when kubectl fails, kubectl's own error text is in the error the model gets", async () => {
    await useFakeKubectl(`echo 'Error from server (Forbidden): pods is forbidden' >&2; exit 1`);
    const tool = listPodsTool({ context: "war-room" });

    await expect(tool.invoke({ namespace: "shop" })).rejects.toThrow(/Forbidden/);
  });
});

describe("pod_logs tool", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(["-f", "--all-containers", "Pod", "pod; ls", ""])(
    "rejects the pod name %j without running kubectl",
    async (pod) => {
      // a fake kubectl that leaves a marker file if it is ever run
      const dir = await useFakeKubectl(`touch "$(dirname "$0")/was-run"`);
      const tool = podLogsTool({ context: "war-room" });

      await expect(tool.invoke({ namespace: "shop", pod })).rejects.toThrow();
      expect(existsSync(join(dir, "was-run"))).toBe(false);
    },
  );

  it("adds --previous only when the model asks for it", async () => {
    // a fake kubectl that prints each argument it receives on its own line
    await useFakeLogs(`printf '%s\\n' "$@"`);
    const tool = podLogsTool({ context: "war-room" });

    const without = String(await tool.invoke({ namespace: "shop", pod: "checkout-1" })).split("\n");
    const withPrevious = String(await tool.invoke({ namespace: "shop", pod: "checkout-1", previous: true })).split(
      "\n",
    );
    const explicitlyOff = String(await tool.invoke({ namespace: "shop", pod: "checkout-1", previous: false })).split(
      "\n",
    );

    expect(without).not.toContain("--previous");
    expect(explicitlyOff).not.toContain("--previous");
    expect(withPrevious).toContain("--previous");
  });

  it("cuts a huge log to a small size but keeps its end, where the error is", async () => {
    await useFakeLogs(
      `i=0; while [ $i -lt 500 ]; do echo "noise noise noise noise noise noise noise"; i=$((i+1)); done; echo "FATAL: the real error"`,
    );
    const tool = podLogsTool({ context: "war-room" });

    const text = String(await tool.invoke({ namespace: "shop", pod: "checkout-1" }));

    expect(text.length).toBeLessThan(2000); // the raw output is about 21,000 characters
    expect(text).toContain("FATAL: the real error");
  });

  // When a container has just restarted, kubectl can exit with success and print this sentence instead of the log.
  // It must reach the model as an error, not as a log it could quote.
  it("fails, instead of returning the text as a log, when kubectl prints that it cannot retrieve the logs", async () => {
    await useFakeLogs(`echo "unable to retrieve container logs for containerd://0123abc"`);
    const tool = podLogsTool({ context: "war-room" });

    await expect(tool.invoke({ namespace: "shop", pod: "checkout-1", previous: true })).rejects.toThrow(
      /unable to retrieve container logs/,
    );
  });

  // `--previous` gets the sentence, and the plain command gets the log, as seen on a just-terminated container.
  const previousIsGone = `case "$*" in *--previous*) printf "unable to retrieve container logs for containerd://0123abc";; *) echo "FATAL: DATABASE_URL is not set";; esac`;

  it("falls back to the current log when the previous one is gone, and says so", async () => {
    await useFakeLogs(previousIsGone);
    const tool = podLogsTool({ context: "war-room" });

    const text = String(await tool.invoke({ namespace: "shop", pod: "checkout-1", previous: true }));

    expect(text).toContain("previous run's log is not available");
    expect(text).toContain("FATAL: DATABASE_URL is not set");
    expect(text).not.toContain("unable to retrieve");
  });

  it("adds no note when the previous log is there", async () => {
    await useFakeLogs(`echo "FATAL: from the previous run"`);
    const tool = podLogsTool({ context: "war-room" });

    const text = String(await tool.invoke({ namespace: "shop", pod: "checkout-1", previous: true }));

    expect(text).toContain("FATAL: from the previous run");
    expect(text).not.toContain("not available");
  });

  it("still returns a log that only mentions that sentence in the middle of other lines", async () => {
    await useFakeLogs(`echo "starting"; echo "note: unable to retrieve container logs for x"; echo "done"`);
    const tool = podLogsTool({ context: "war-room" });

    const text = String(await tool.invoke({ namespace: "shop", pod: "checkout-1" }));

    expect(text).toContain("starting");
    expect(text).toContain("done");
  });

  describe("with several containers", () => {
    // one healthy container and one that crashes, as in cluster/multi.yaml
    const pod = { namespace: "shop", pod: "multi-1" };

    /** Answers the container list with the given names, and each container's log from the script. */
    const containers = (names: string, logs: string) =>
      useFakeKubectl(`case "$*" in *"get pod"*) echo "${names}";; *) ${logs};; esac`);

    it("asks the cluster for the pod's container names, then reads each container's log by name", async () => {
      const dir = await containers("web worker", `echo "$@" >> "$(dirname "$0")/calls"; echo "log"`);
      const tool = podLogsTool({ context: "war-room" });

      await tool.invoke(pod);

      const calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
      expect(calls).toHaveLength(2);
      expect(calls[0]).toContain("-c web");
      expect(calls[1]).toContain("-c worker");
    });

    it("reads init containers first and labels them, so their log is not taken for the app's", async () => {
      await containers("migrate|app", `echo "log"`);
      const tool = podLogsTool({ context: "war-room" });

      const text = String(await tool.invoke(pod));

      expect(text).toMatch(/=== init container: migrate ===[\s\S]*=== container: app ===/);
    });

    it("labels each container's log with its name, so the model cannot mix them up", async () => {
      await containers(
        "web worker",
        `case "$*" in *"-c web"*) echo "listening on 8080";; *) echo "FATAL: queue is down";; esac`,
      );
      const tool = podLogsTool({ context: "war-room" });

      const text = String(await tool.invoke(pod));

      expect(text).toMatch(/container: web[\s\S]*listening on 8080[\s\S]*container: worker[\s\S]*FATAL: queue is down/);
      expect(text.indexOf("listening on 8080")).toBeLessThan(text.indexOf("container: worker"));
    });

    it("applies `previous` to every container, and falls back to the current log per container, saying which", async () => {
      await containers(
        "web worker",
        `case "$*" in *"-c web"*--previous*) echo "web: the previous run";; *"-c worker"*--previous*) printf "unable to retrieve container logs for x";; *"-c worker"*) echo "worker: current only";; esac`,
      );
      const tool = podLogsTool({ context: "war-room" });

      const text = String(await tool.invoke({ ...pod, previous: true }));
      const [web, worker] = text.split(/container: worker/);

      expect(web).toContain("web: the previous run");
      expect(web).not.toContain("not available");
      expect(worker).toContain("previous run's log is not available");
      expect(worker).toContain("worker: current only");
    });

    // seen on a real cluster: a container that never restarted has no previous run, and kubectl fails instead of
    // printing the sentence
    it("falls back to the current log for a container that never restarted, where kubectl fails on --previous", async () => {
      await containers(
        "web",
        `case "$*" in *--previous*) echo 'Error from server (BadRequest): previous terminated container "web" in pod "multi-1" not found' >&2; exit 1;; *) echo "web: listening on 8080";; esac`,
      );
      const tool = podLogsTool({ context: "war-room" });

      const text = String(await tool.invoke({ ...pod, previous: true }));

      expect(text).toContain("previous run's log is not available");
      expect(text).toContain("web: listening on 8080");
    });

    it("keeps a container's error in its own section, and still returns the other container's log", async () => {
      await containers(
        "web worker",
        `case "$*" in *"-c web"*) echo "listening on 8080";; *) echo "container worker is waiting to start" >&2; exit 1;; esac`,
      );
      const tool = podLogsTool({ context: "war-room" });

      const text = String(await tool.invoke(pod));

      expect(text).toContain("listening on 8080");
      expect(text).toMatch(/container: worker[\s\S]*waiting to start/);
    });

    it("fails when no container's log could be read", async () => {
      await containers("web worker", `echo "unable to retrieve container logs for x"`);
      const tool = podLogsTool({ context: "war-room" });

      await expect(tool.invoke(pod)).rejects.toThrow(/unable to retrieve container logs/);
    });

    it("cuts each container's log to its own size, so a noisy container does not push out the others", async () => {
      await containers(
        "web worker",
        `case "$*" in *"-c web"*) i=0; while [ $i -lt 500 ]; do echo "noise noise noise noise noise noise"; i=$((i+1)); done; echo "web: the end";; *) echo "worker: FATAL";; esac`,
      );
      const tool = podLogsTool({ context: "war-room" });

      const text = String(await tool.invoke(pod));

      expect(text.length).toBeLessThan(2500); // the raw web log alone is about 18,000 characters
      expect(text).toContain("web: the end");
      expect(text).toContain("worker: FATAL");
    });

    it("fails, without reading any log, when the pod has no containers listed", async () => {
      const dir = await containers("", `touch "$(dirname "$0")/log-read"`);
      const tool = podLogsTool({ context: "war-room" });

      await expect(tool.invoke(pod)).rejects.toThrow(/no containers/i);
      expect(existsSync(join(dir, "log-read"))).toBe(false);
    });

    it.each(["--all-containers", "-f", "web;ls", "Web"])(
      "does not pass the container name %j to kubectl: it must look like a Kubernetes name",
      async (name) => {
        const dir = await containers(name, `touch "$(dirname "$0")/log-read"`);
        const tool = podLogsTool({ context: "war-room" });

        await expect(tool.invoke(pod)).rejects.toThrow();
        expect(existsSync(join(dir, "log-read"))).toBe(false);
      },
    );
  });
});

describe("get_events tool", () => {
  afterEach(() => vi.unstubAllEnvs());
  const eventsFixture = new URL("./fixtures/events-shop.json", import.meta.url).pathname;

  it("has the name get_events and a description for the model", () => {
    const tool = eventsTool({ context: "war-room" });

    expect(tool.name).toBe("get_events");
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it.each(["-A", "--all-namespaces", "shop; ls", "Shop", ""])(
    "rejects the namespace %j without running kubectl",
    async (namespace) => {
      const dir = await useFakeKubectl(`touch "$(dirname "$0")/was-run"`);
      const tool = eventsTool({ context: "war-room" });

      await expect(tool.invoke({ namespace })).rejects.toThrow();
      expect(existsSync(join(dir, "was-run"))).toBe(false);
    },
  );

  it.each(["-f", "--all-containers", "Pod", "pod; ls", ""])(
    "rejects the pod name %j without running kubectl",
    async (pod) => {
      const dir = await useFakeKubectl(`touch "$(dirname "$0")/was-run"`);
      const tool = eventsTool({ context: "war-room" });

      await expect(tool.invoke({ namespace: "shop", pod })).rejects.toThrow();
      expect(existsSync(join(dir, "was-run"))).toBe(false);
    },
  );

  it("asks kubectl for the events of one pod only when a pod is given", async () => {
    // a fake kubectl that saves the arguments it receives, and answers with an empty event list
    const dir = await useFakeKubectl(`printf '%s\\n' "$@" > "$(dirname "$0")/args"; echo '{"items":[]}'`);
    const tool = eventsTool({ context: "war-room" });
    const argsSent = () => readFileSync(join(dir, "args"), "utf8").trim().split("\n");

    await tool.invoke({ namespace: "shop" });
    expect(argsSent()).toEqual(expect.arrayContaining(["events", "-n", "shop", "-o", "json"]));
    expect(argsSent()).not.toContain("--for");

    await tool.invoke({ namespace: "shop", pod: "checkout-1" });
    expect(argsSent()).toEqual(expect.arrayContaining(["events", "-n", "shop", "--for", "pod/checkout-1"]));
  });

  it("returns the summary as JSON text, not the raw events", async () => {
    await useFakeKubectl(`cat "${eventsFixture}"`);
    const tool = eventsTool({ context: "war-room" });

    const text = String(await tool.invoke({ namespace: "shop" }));
    const events = JSON.parse(text);

    expect(Array.isArray(events)).toBe(true);
    expect(events.length).toBeGreaterThan(0);
    expect(Object.keys(events[0]).sort()).toEqual(["count", "lastSeen", "message", "object", "reason", "type"]);
  });

  it("when kubectl fails, kubectl's own error text is in the error the model gets", async () => {
    await useFakeKubectl(`echo 'Error from server (Forbidden): events is forbidden' >&2; exit 1`);
    const tool = eventsTool({ context: "war-room" });

    await expect(tool.invoke({ namespace: "shop" })).rejects.toThrow(/Forbidden/);
  });
});
