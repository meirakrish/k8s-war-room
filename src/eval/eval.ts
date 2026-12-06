// The evaluation: runs the team several times against the cluster and counts, for each pod, how often each step went right.
//   pnpm eval --runs 5 --context minikube    run the team 5 times (each run is saved in runs/), then report
//   pnpm eval --score runs/a.db runs/b.db    report on runs that are already saved
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expectations } from "./expectations.ts";
import { formatReport, scoreRunFiles, summarize } from "./score.ts";

const args = process.argv.slice(2);
const runsDir = join(import.meta.dirname, "..", "..", "runs");
const value = (flag: string): string | undefined => args[args.indexOf(flag) + 1];

let files: string[];
if (args.includes("--score")) {
  files = args.slice(args.indexOf("--score") + 1).filter((arg) => !arg.startsWith("--"));
} else {
  const count = Number(value("--runs") ?? 3);
  if (!Number.isInteger(count) || count < 1) {
    console.error("--runs needs a whole number of 1 or more");
    process.exit(1);
  }
  const context = value("--context");
  mkdirSync(runsDir, { recursive: true });
  const before = new Set(readdirSync(runsDir));
  files = [];
  for (let i = 1; i <= count; i++) {
    console.log(`run ${i} of ${count}...`);
    // each run is the normal script, told to open no browser and to stop when it is done
    const result = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--env-file-if-exists=.env",
        join(import.meta.dirname, "..", "war-room.ts"),
        "--no-open",
        "--exit-when-done",
        ...(context ? ["--context", context] : []),
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    if (result.status !== 0)
      console.error(`run ${i} ended with status ${result.status}; it is still scored if it saved a file`);
    const created = readdirSync(runsDir).filter((name) => name.endsWith(".db") && !before.has(name));
    for (const name of created) before.add(name);
    files.push(...created.map((name) => join(runsDir, name)));
  }
}

const { runs, skipped } = await scoreRunFiles(files, expectations);
for (const file of skipped) console.error(`skipped ${file}: not a saved run`);
console.log(`\n${formatReport(summarize(runs))}`);
