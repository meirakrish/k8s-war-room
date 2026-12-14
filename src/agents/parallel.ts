/**
 * Calls `work` for every item, at most `limit` at a time, starting them in order. Ends when all are done, and rejects as
 * soon as one call rejects.
 */
export async function runWithLimit<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  // Each lane takes the next item from the same iterator as soon as it is free.
  const queue = items.values();
  const lane = async (): Promise<void> => {
    for (const item of queue) await work(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/** How many tasks of one agent run at once: WAR_ROOM_PARALLEL, or 2. Ollama needs as many OLLAMA_NUM_PARALLEL slots. */
export function parseParallel(env: Record<string, string | undefined>): number {
  const text = env.WAR_ROOM_PARALLEL?.trim();
  if (!text) return 2;
  const limit = Number(text);
  if (!Number.isInteger(limit) || limit < 1) throw new Error("WAR_ROOM_PARALLEL must be a whole number, 1 or more");
  return limit;
}
