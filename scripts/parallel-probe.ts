// Does Ollama generate two requests at the same time, and is that faster than one after the other?
// Run: node scripts/parallel-probe.ts   (OLLAMA_HOST and LLM_MODEL override the server and the model)

const host = process.env.OLLAMA_HOST ?? "http://localhost:11434";
const model = process.env.LLM_MODEL ?? "qwen3.5:9b";
const tokens = 200;

/** Sends one request and returns how many seconds after `start` it finished, and how many tokens it generated. */
async function generate(start: number): Promise<{ done: number; count: number }> {
  const response = await fetch(`${host}/api/generate`, {
    method: "POST",
    body: JSON.stringify({
      model,
      prompt: "Explain why a Kubernetes pod can be in CrashLoopBackOff.",
      stream: false,
      // The same seed and temperature, so every request does about the same work.
      options: { num_predict: tokens, temperature: 0, seed: 1 },
    }),
  });
  if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
  const { eval_count } = (await response.json()) as { eval_count: number };
  return { done: (performance.now() - start) / 1000, count: eval_count };
}

function print(name: string, results: { done: number; count: number }[]): number {
  const total = Math.max(...results.map((r) => r.done));
  const each = results.map((r) => `${r.done.toFixed(1)}s (${r.count} tokens)`).join(", ");
  console.log(`${name}: ${each}; total ${total.toFixed(1)}s`);
  return total;
}

// The first request also loads the model, so it is not timed.
await generate(performance.now());

let start = performance.now();
const first = await generate(start);
const sequential = print("one after the other", [first, await generate(start)]);

start = performance.now();
const together = print("together           ", await Promise.all([generate(start), generate(start)]));

console.log(`together is ${(sequential / together).toFixed(2)}x as fast`);
