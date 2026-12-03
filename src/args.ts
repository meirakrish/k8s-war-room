export const parseCliArgs = (args: string[]): { context: string; verbose: boolean } => {
  const isVerbose = args.includes("--verbose");

  // search for context
  let contextFlag = false;
  let contextValue: string = "noContextValue";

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

  if (contextValue === "noContextValue") {
    throw new Error("context has no value");
  }

  return {
    context: contextValue,
    verbose: isVerbose,
  };
};
