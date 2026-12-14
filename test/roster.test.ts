import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { lookupTaskDescription } from "../src/agents/lookup.ts";
import { createWorkers } from "../src/agents/roster.ts";
import { createMemoryBoard } from "../src/board/memory.ts";
import type { Board, Task } from "../src/board/types.ts";
import type { Skill } from "../src/skills/loader.ts";

const skills: Skill[] = [{ name: "oomkilled", description: "Use when a pod was OOMKilled.", body: "Runbook text." }];
const apiKey = "secret-key-123";
const query = 'nginx: [emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)';

const recorded = readFileSync(join(import.meta.dirname, "fixtures", "brave-search.json"), "utf8");

const answering = (body = JSON.stringify({ web: { results: [] } })) =>
  vi.fn(async (..._args: Parameters<typeof fetch>) => new Response(body));

const workers = (fetch = answering()) => createWorkers({ context: "minikube", skills, apiKey, fetch });
const worker = (name: string, fetch = answering()) => workers(fetch).find((w) => w.name === name)!;

/** A task for the given agent, claimed by it, read back from the board as the run loop would have it. */
async function claimed(board: Board, agent: string, description: string): Promise<Task> {
  const id = await board.addTask("triage", description, agent);
  await board.claimTask(agent, id);
  return (await board.listAllTasks()).find((t) => t.id === id)!;
}

const names = (tools: { name: string }[]) => tools.map((t) => t.name).sort();
const podTask = "Namespace: shop, Pod: checkout-d6466c98c-kcwnw, phase: Running, reason: CrashLoopBackOff";
const finding = {
  cause: "the app has no database URL",
  evidence: "FATAL: DATABASE_URL is not set",
  notVisible: "the pod spec",
};
const hypothesis = {
  explanation: "sources suggest a non-root user",
  notVerified: "the pod spec",
};

describe("createWorkers", () => {
  it("lists logs and events before web, and the remediator and the reviewer last, so each finds the tasks the others create", () => {
    expect(workers().map((w) => w.name)).toEqual(["logs", "events", "services", "web", "remediator", "reviewer"]);
  });

  it("throws when there is no API key, and names the variable", () => {
    expect(() => createWorkers({ context: "minikube", skills, apiKey: "" })).toThrow(/BRAVE_API_KEY/);
  });

  it("gives every worker a system prompt", () => {
    for (const w of workers())
      expect(w.systemPrompt("- oomkilled: Use when a pod was OOMKilled.").length).toBeGreaterThan(50);
  });
});

describe("the tools of each worker", () => {
  it("logs: pod_logs, load_skill and submit_finding", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "logs", podTask);
    expect(names(worker("logs").tools({ board, task }))).toEqual(["load_skill", "pod_logs", "submit_finding"]);
  });

  it("events: get_events, load_skill and submit_finding", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "events", podTask);
    expect(names(worker("events").tools({ board, task }))).toEqual(["get_events", "load_skill", "submit_finding"]);
  });

  it("web: web_search and submit_hypothesis, with no cluster tool and no skills", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "web", lookupTaskDescription("shop", "checkout-d6466c98c-kcwnw", query));
    expect(names(worker("web").tools({ board, task }))).toEqual(["submit_hypothesis", "web_search"]);
  });

  it("only the web worker can search the web", async () => {
    const board = createMemoryBoard();
    for (const name of ["logs", "events"]) {
      const task = await claimed(board, name, podTask);
      expect(names(worker(name).tools({ board, task }))).not.toContain("web_search");
    }
  });
});

describe("submitting a result", () => {
  it.each(["logs", "events"])("%s: submit_finding completes this task, as that agent", async (name) => {
    const board = createMemoryBoard();
    const task = await claimed(board, name, podTask);
    const submit = worker(name)
      .tools({ board, task })
      .find((t) => t.name === "submit_finding")!;

    await submit.invoke(finding);

    expect((await board.listAllTasks())[0]).toMatchObject({ id: task.id, status: "closed" });
    expect(await board.listAllPosts()).toMatchObject([{ author: name, type: "finding", taskId: task.id }]);
  });

  it("web: submit_hypothesis completes this task and posts a hypothesis, not a finding", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "web", lookupTaskDescription("shop", "checkout-d6466c98c-kcwnw", query));
    const tools = worker("web").tools({ board, task });

    await tools.find((t) => t.name === "web_search")!.invoke({});
    await tools.find((t) => t.name === "submit_hypothesis")!.invoke(hypothesis);

    expect((await board.listAllTasks())[0]).toMatchObject({ id: task.id, status: "closed" });
    expect(await board.listAllPosts()).toMatchObject([{ author: "web", type: "hypothesis", taskId: task.id }]);
  });

  it("each call builds tools for its own task", async () => {
    const board = createMemoryBoard();
    const first = await claimed(board, "logs", podTask);
    const second = await claimed(board, "logs", podTask.replace("checkout", "payments"));

    const submitFirst = worker("logs")
      .tools({ board, task: first })
      .find((t) => t.name === "submit_finding")!;
    await submitFirst.invoke(finding);

    const tasks = await board.listAllTasks();
    expect(tasks.find((t) => t.id === first.id)!.status).toBe("closed");
    expect(tasks.find((t) => t.id === second.id)!.status).toBe("inProgress");
  });
});

describe("the links in the web worker's hypothesis", () => {
  it("are the links of the search results, even when the model sends different ones", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "web", lookupTaskDescription("shop", "checkout-d6466c98c-kcwnw", query));
    const tools = worker("web", answering(recorded)).tools({ board, task });

    await tools.find((t) => t.name === "web_search")!.invoke({});
    await tools
      .find((t) => t.name === "submit_hypothesis")!
      .invoke({ ...hypothesis, sources: "https://stackoverflow.com/questions/7046840/wrong" });

    const evidence = (await board.listAllPosts())[0]!.evidence;
    expect(evidence).toContain("https://stackoverflow.com/questions/70446840/");
    expect(evidence).not.toContain("7046840/wrong");
  });

  it("only count links the model was shown: at most the first three results", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "web", lookupTaskDescription("shop", "checkout-d6466c98c-kcwnw", query));
    const tools = worker("web", answering(recorded)).tools({ board, task });

    await tools.find((t) => t.name === "web_search")!.invoke({});
    await tools.find((t) => t.name === "submit_hypothesis")!.invoke(hypothesis);

    const evidence = (await board.listAllPosts())[0]!.evidence;
    expect(evidence.split(", ")).toHaveLength(3);
    expect(evidence).not.toContain("github.com/nginx/docker-nginx/issues/524"); // the fourth result
  });

  it("must come from a search: submitting before web_search is refused", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "web", lookupTaskDescription("shop", "checkout-d6466c98c-kcwnw", query));
    const submit = worker("web")
      .tools({ board, task })
      .find((t) => t.name === "submit_hypothesis")!;

    await expect(submit.invoke(hypothesis)).rejects.toThrow(/web_search/);
    expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress" });
  });
});

describe("the web worker's search", () => {
  it("searches for the query written in its task, and nothing else", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "web", lookupTaskDescription("shop", "checkout-d6466c98c-kcwnw", query));
    const fetchMock = answering();
    const search = worker("web", fetchMock)
      .tools({ board, task })
      .find((t) => t.name === "web_search")!;

    await search.invoke({});

    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.searchParams.get("q")).toBe(query);
    expect(String(fetchMock.mock.calls[0]![0])).not.toContain("checkout");
  });

  it("throws when its task holds no query, instead of searching for something else", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "web", podTask);
    expect(() => worker("web").tools({ board, task })).toThrow();
  });
});

describe("the remediator worker", () => {
  const remediationText =
    "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, owner: Deployment/recommender\nCause: killed for exceeding its memory limit\nEvidence: reason OOMKilled, exit code 137";
  const proposal = {
    summary: "Raise the memory limit of recommender from 64Mi to 128Mi",
    reason: "The container was killed for exceeding its 64Mi memory limit.",
    risk: "Uses more memory on the node, and the pods restart.",
    action: "set_memory_limit",
    container: "app",
    memory: "128Mi",
  };

  it("has get_workload and propose_fix, and nothing that can change the cluster or search the web", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "remediator", remediationText);

    expect(names(worker("remediator").tools({ board, task }))).toEqual(["get_workload", "propose_fix"]);
  });

  it("proposes for the namespace and the Deployment written in its task, and completes that task", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "remediator", remediationText);
    const propose = worker("remediator")
      .tools({ board, task })
      .find((t) => t.name === "propose_fix")!;

    await propose.invoke(proposal);

    expect((await board.listAllTasks())[0]).toMatchObject({ id: task.id, status: "closed" });
    const [post] = await board.listAllPosts();
    expect(post).toMatchObject({ author: "remediator", type: "decision", taskId: task.id });
    expect(JSON.parse(post!.evidence)).toMatchObject({ namespace: "shop", workload: "recommender" });
  });

  it("cannot be aimed at another namespace or Deployment by the model", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "remediator", remediationText);
    const propose = worker("remediator")
      .tools({ board, task })
      .find((t) => t.name === "propose_fix")!;

    await expect(propose.invoke({ ...proposal, namespace: "kube-system", workload: "coredns" })).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);
  });

  it("throws when its task names no Deployment, instead of proposing for something else", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "remediator", "Namespace: shop, Pod: p-5d4c8b7f9-aaaaa, owner: DaemonSet/p");

    expect(() => worker("remediator").tools({ board, task })).toThrow();
  });

  it("has a system prompt", () => {
    expect(worker("remediator").systemPrompt("").length).toBeGreaterThan(50);
  });
});

describe("the reviewer worker", () => {
  const reviewText = [
    "Namespace: shop, Pod: recommender-5c5b6ccfbc-9h2j9, owner: Deployment/recommender",
    "Cause: killed for exceeding its memory limit",
    "Proposal: Raise the memory limit of recommender",
  ].join("\n");
  const verdict = {
    verdict: "ok",
    reasons: "The container exists and the new limit is higher.",
    checked: "get_workload showed app with a 64Mi limit.",
  };

  it("has get_workload and submit_review, and nothing that can propose, search or change the cluster", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "reviewer", reviewText);

    expect(names(worker("reviewer").tools({ board, task }))).toEqual(["get_workload", "submit_review"]);
  });

  it("delivers its verdict as the reviewer, completing this task", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "reviewer", reviewText);
    const submit = worker("reviewer")
      .tools({ board, task })
      .find((t) => t.name === "submit_review")!;

    await submit.invoke(verdict);

    expect((await board.listAllTasks())[0]).toMatchObject({ id: task.id, status: "closed" });
    expect(await board.listAllPosts()).toMatchObject([{ author: "reviewer", type: "decision", taskId: task.id }]);
  });

  it("throws when its task names no Deployment, instead of reviewing something else", async () => {
    const board = createMemoryBoard();
    const task = await claimed(board, "reviewer", "Namespace: shop, Pod: p-5d4c8b7f9-aaaaa, owner: DaemonSet/p");

    expect(() => worker("reviewer").tools({ board, task })).toThrow();
  });

  it("has a system prompt", () => {
    expect(worker("reviewer").systemPrompt("").length).toBeGreaterThan(50);
  });
});
