import type { LoopResult } from "./loop.ts";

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
      why = `no result was submitted; the model's last reply: "${last.answer}"`;
    } catch (error) {
      why = String(error);
    }
    if (await isDone()) break;
    onMiss(why, attempt);
  }
  return last;
}
