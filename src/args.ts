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
