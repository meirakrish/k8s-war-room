import { AIMessage, ToolMessage } from "@langchain/core/messages";
import type { LoopResult } from "./loop.ts";

/**
 * One line that says what a run did: the tools it called (and which failed), why the model server stopped, the size of
 * the last model call in tokens, and the reply.
 */
export function describeRun(result: LoopResult): string {
  const failed = new Set(
    result.messages
      .filter((m) => m instanceof ToolMessage && m.status === "error")
      .map((m) => (m as ToolMessage).tool_call_id),
  );
  const replies = result.messages.filter((m) => m instanceof AIMessage) as AIMessage[];
  const calls = replies
    .flatMap((m) => m.tool_calls ?? [])
    .map((call) => (call.id && failed.has(call.id) ? `${call.name} (error)` : call.name));

  const last = replies.at(-1);
  const stop = last?.response_metadata?.["done_reason"] ?? "unknown";
  const usage = last?.usage_metadata;
  const tokens = usage ? `${usage.input_tokens} in, ${usage.output_tokens} out` : "unknown";

  return `calls: ${calls.join(", ") || "none"}; stop reason: ${stop}; last call tokens: ${tokens}; reply: "${result.answer}"`;
}

/**
 * Runs an agent on a task, and runs it once more if the task ends without a submitted result, whatever the reason:
 * an error (for example a tool call the model server could not parse), or a model that stopped without submitting.
 * Each run starts with fresh messages. Once the result is submitted there is never a second run.
 *
 * `onMiss` is told why an attempt produced no result. Returns the last run that ended normally, or undefined if
 * every run failed with an error.
 */
export async function runWithRetry(
  run: () => Promise<LoopResult>,
  isDone: () => Promise<boolean>,
  onMiss: (why: string, attempt: number) => void,
): Promise<LoopResult | undefined> {
  let last: LoopResult | undefined;
  for (const attempt of [1, 2]) {
    let why: string;
    try {
      last = await run();
      why = `no result was submitted; ${describeRun(last)}`;
    } catch (error) {
      why = String(error);
    }
    if (await isDone()) break;
    onMiss(why, attempt);
  }
  return last;
}
