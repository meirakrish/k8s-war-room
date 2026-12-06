/**
 * The cluster context and whether to print the model's messages, from the command line.
 * `--context <name>` wins. Without it the context is KUBE_CONTEXT from `env` (the `.env` file, for the scripts that load
 * it), so it need not be typed on every run. With neither, it throws and says how to give one.
 */
export const parseCliArgs = (
  args: string[],
  env: Record<string, string | undefined> = {},
): { context: string; verbose: boolean } => {
  const isVerbose = args.includes("--verbose");

  // search for context
  let contextFlag = false;
  let contextValue: string | undefined;

  for (const arg of args) {
    if (arg === "--context") {
      contextFlag = true;
      continue;
    }

    if (contextFlag && arg.startsWith("--verbose")) {
      throw new Error("context has no value");
    }

    if (contextFlag && !arg.startsWith("--")) {
      contextValue = arg;
      break;
    }
  }

  if (contextValue === undefined) {
    // `--context` with nothing after it is a mistake, not a request for the default
    if (contextFlag) {
      throw new Error("context has no value");
    }

    const fromEnv = env.KUBE_CONTEXT?.trim();
    if (fromEnv) {
      return { context: fromEnv, verbose: isVerbose };
    }
    throw new Error(
      "No cluster context. Pass --context <name>, or set KUBE_CONTEXT in .env. `kubectl config get-contexts` lists them.",
    );
  }

  return {
    context: contextValue,
    verbose: isVerbose,
  };
};

/** What the script is asked to do: run the team (the default), show a saved run again, or list the saved runs. */
export type RunMode = { kind: "live" } | { kind: "replay"; file: string } | { kind: "list" };

/**
 * `--replay <file>` shows a saved run, and `--list-runs` lists the saved ones. Neither needs a cluster, a model or a context.
 * Asking for both is an error, and so is `--replay` with no file.
 */
export const parseRunMode = (args: string[]): RunMode => {
  const at = args.indexOf("--replay");
  const file = at === -1 ? undefined : args[at + 1];
  if (at !== -1 && (file === undefined || file.startsWith("--"))) {
    throw new Error("--replay needs a file: pnpm war-room --replay runs/<file>.db");
  }
  if (file !== undefined && args.includes("--list-runs")) {
    throw new Error("Choose one: --replay <file> or --list-runs");
  }
  if (file !== undefined) return { kind: "replay", file };
  return args.includes("--list-runs") ? { kind: "list" } : { kind: "live" };
};
