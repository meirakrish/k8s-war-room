import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { describe, expect, it, vi } from "vitest";
import type { LoopResult } from "../src/agents/loop.ts";
import { describeRun, runWithRetry } from "../src/agents/retry.ts";

const reply = (answer: string): LoopResult => ({ answer, messages: [], steps: 1 });
const ok = reply("done");

/** `isDone` that answers from a list, one entry per check. */
const doneAfter = (...answers: boolean[]) => vi.fn(async () => answers.shift() ?? false);

describe("runWithRetry", () => {
  it("runs once when the result was submitted", async () => {
    const run = vi.fn(async () => ok);
    const onMiss = vi.fn();

    expect(await runWithRetry(run, doneAfter(true), onMiss)).toBe(ok);
    expect(run).toHaveBeenCalledTimes(1);
    expect(onMiss).not.toHaveBeenCalled();
  });

  it("runs again when the model stopped without submitting, even with an empty reply", async () => {
    const run = vi.fn(async () => ok).mockResolvedValueOnce(reply(""));
    const onMiss = vi.fn();

    expect(await runWithRetry(run, doneAfter(false, true), onMiss)).toBe(ok);
    expect(run).toHaveBeenCalledTimes(2);
    expect(onMiss).toHaveBeenCalledWith(expect.stringContaining('reply: ""'), 1);
  });

  it("runs again after an error", async () => {
    const run = vi.fn(async () => ok).mockRejectedValueOnce(new Error("XML syntax error"));
    const onMiss = vi.fn();

    expect(await runWithRetry(run, doneAfter(false, true), onMiss)).toBe(ok);
    expect(onMiss).toHaveBeenCalledWith(expect.stringContaining("XML syntax error"), 1);
  });

  it("gives up after two attempts without throwing", async () => {
    const run = vi.fn(async (): Promise<LoopResult> => {
      throw new Error("still broken");
    });
    const onMiss = vi.fn();

    expect(await runWithRetry(run, doneAfter(false, false), onMiss)).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(2);
    expect(onMiss).toHaveBeenCalledTimes(2);
  });

  it("does not run again when the result was submitted before an error", async () => {
    const run = vi.fn(async (): Promise<LoopResult> => {
      throw new Error("failed after submitting");
    });

    await runWithRetry(run, doneAfter(true), () => {});

    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("describeRun", () => {
  it("lists the tool calls, marks the failed one, and gives the stop reason, the tokens and the reply", () => {
    const result: LoopResult = {
      answer: "",
      steps: 3,
      messages: [
        new AIMessage({ content: "", tool_calls: [{ name: "load_skill", args: {}, id: "a" }] }),
        new ToolMessage({ tool_call_id: "a", content: "runbook" }),
        new AIMessage({ content: "", tool_calls: [{ name: "pod_logs", args: {}, id: "b" }] }),
        new ToolMessage({ tool_call_id: "b", content: "boom", status: "error" }),
        new AIMessage({
          content: "",
          response_metadata: { done_reason: "length" },
          usage_metadata: { input_tokens: 4000, output_tokens: 96, total_tokens: 4096 },
        }),
      ],
    };

    expect(describeRun(result)).toBe(
      'calls: load_skill, pod_logs (error); stop reason: length; last call tokens: 4000 in, 96 out; reply: ""',
    );
  });

  it("says so when there are no calls and the server gave no details", () => {
    expect(describeRun(reply("hello"))).toBe(
      'calls: none; stop reason: unknown; last call tokens: unknown; reply: "hello"',
    );
  });
});
