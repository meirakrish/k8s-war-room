import { describe, expect, it } from "vitest";
import { createMemoryBoard } from "../src/board/memory.ts";
import { submitHypothesisTool } from "../src/board/tools.ts";

const description = "Pod: gateway-7fcb7889-cw562\nSearch the web for an explanation of this error: mkdir() failed";
const result = {
  explanation:
    "The sources say nginx fails like this when it runs as a non-root user and cannot write its cache directory.",
  sources: "https://stackoverflow.com/questions/70446840, https://github.com/nginx/docker-nginx/issues/524",
  notVerified: "Whether this pod runs as non-root is not confirmed by the search.",
};

/** A lookup task for the web agent, claimed by it, as it is when the agent starts working. */
async function claimedTask() {
  const board = createMemoryBoard();
  const taskId = await board.addTask("lookup", description, "web");
  await board.claimTask("web", taskId);
  return { board, taskId, tool: submitHypothesisTool({ board, agent: "web", taskId }) };
}

describe("submit_hypothesis tool", () => {
  it("has the name submit_hypothesis and a real description", () => {
    const tool = submitHypothesisTool({ board: createMemoryBoard(), agent: "web", taskId: "t1" });

    expect(tool.name).toBe("submit_hypothesis");
    expect(tool.description.length).toBeGreaterThan(40);
  });

  it("posts one hypothesis for the task and completes it", async () => {
    const { board, taskId, tool } = await claimedTask();

    await tool.invoke(result);

    expect((await board.listAllTasks())[0]).toMatchObject({ status: "closed" });
    expect(await board.listAllPosts()).toEqual([
      {
        author: "web",
        type: "hypothesis",
        taskId,
        text: `Explanation: ${result.explanation}\nNot verified: ${result.notVerified}`,
        evidence: result.sources,
      },
    ]);
  });

  it("never posts a finding", async () => {
    const { board, tool } = await claimedTask();

    await tool.invoke(result);

    expect((await board.listAllPosts()).map((p) => p.type)).toEqual(["hypothesis"]);
  });

  it("takes the author and the task from the code, not from the model", async () => {
    const { board, taskId, tool } = await claimedTask();

    await tool.invoke({ ...result, agent: "logs", author: "logs", taskId: "someone-elses-task" });

    const [post] = await board.listAllPosts();
    expect(post).toMatchObject({ author: "web", taskId });
  });

  it("refuses a second result for the same task", async () => {
    const { board, tool } = await claimedTask();
    await tool.invoke(result);

    await expect(tool.invoke(result)).rejects.toThrow(/already/);
    expect(await board.listAllPosts()).toHaveLength(1);
  });

  it("refuses an agent that did not claim the task, and posts nothing", async () => {
    const { board, taskId } = await claimedTask();

    await expect(submitHypothesisTool({ board, agent: "logs", taskId }).invoke(result)).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);
    expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress" });
  });

  it("refuses a task that nobody claimed", async () => {
    const board = createMemoryBoard();
    const taskId = await board.addTask("lookup", description, "web");

    await expect(submitHypothesisTool({ board, agent: "web", taskId }).invoke(result)).rejects.toThrow();
    expect(await board.listAllPosts()).toEqual([]);
  });

  it.each(["explanation", "sources", "notVerified"] as const)(
    "rejects a result without %s: the task stays in progress",
    async (field) => {
      const { board, tool } = await claimedTask();
      const { [field]: _left, ...incomplete } = result;

      await expect(tool.invoke(incomplete)).rejects.toThrow();
      await expect(tool.invoke({ ...result, [field]: "" })).rejects.toThrow();
      expect((await board.listAllTasks())[0]).toMatchObject({ status: "inProgress" });
      expect(await board.listAllPosts()).toEqual([]);
    },
  );

  it.each(["explanation", "sources", "notVerified"] as const)(
    "accepts 500 characters in %s and rejects 501",
    async (field) => {
      const { board, tool } = await claimedTask();

      await expect(tool.invoke({ ...result, [field]: "a".repeat(501) })).rejects.toThrow();
      expect(await board.listAllPosts()).toEqual([]);

      await expect(tool.invoke({ ...result, [field]: "a".repeat(500) })).resolves.toBeDefined();
      expect(await board.listAllPosts()).toHaveLength(1);
    },
  );
});
