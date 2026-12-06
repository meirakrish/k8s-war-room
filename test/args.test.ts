import { describe, expect, it } from "vitest";
import { parseCliArgs, parseRunMode } from "../src/args.ts";

describe("parseCliArgs", () => {
  it("takes the context from --context", () => {
    expect(parseCliArgs(["--context", "minikube"])).toEqual({ context: "minikube", verbose: false });
  });

  it("turns on verbose output with --verbose", () => {
    expect(parseCliArgs(["--context", "minikube", "--verbose"])).toEqual({ context: "minikube", verbose: true });
  });

  it("accepts the flags in either order", () => {
    const expected = { context: "minikube", verbose: true };
    expect(parseCliArgs(["--context", "minikube", "--verbose"])).toEqual(expected);
    expect(parseCliArgs(["--verbose", "--context", "minikube"])).toEqual(expected);
  });

  it("throws when no arguments are given, and says how to give a context", () => {
    expect(() => parseCliArgs([])).toThrow(/--context/);
    expect(() => parseCliArgs([])).toThrow(/KUBE_CONTEXT/);
  });

  it("throws when --context is missing, even with other flags", () => {
    expect(() => parseCliArgs(["--verbose"])).toThrow();
  });

  it("throws when --context has no value", () => {
    expect(() => parseCliArgs(["--context"])).toThrow();
  });

  it("throws when --context is followed by another flag instead of a value", () => {
    expect(() => parseCliArgs(["--context", "--verbose"])).toThrow();
  });
});

// A default for the context, so it need not be typed on every run: KUBE_CONTEXT, usually in the .env file.
describe("parseCliArgs: the default context from KUBE_CONTEXT", () => {
  const env = { KUBE_CONTEXT: "minikube" };

  it("uses it when there is no --context", () => {
    expect(parseCliArgs([], env)).toEqual({ context: "minikube", verbose: false });
  });

  it("lets --context win over it", () => {
    expect(parseCliArgs(["--context", "staging"], env)).toEqual({ context: "staging", verbose: false });
  });

  it("still reads --verbose when the context comes from it", () => {
    expect(parseCliArgs(["--verbose"], env)).toEqual({ context: "minikube", verbose: true });
  });

  it("ignores spaces around it", () => {
    expect(parseCliArgs([], { KUBE_CONTEXT: "  minikube  " }).context).toBe("minikube");
  });

  it.each(["", "   "])("treats an empty value (%j) as not set", (value) => {
    expect(() => parseCliArgs([], { KUBE_CONTEXT: value })).toThrow(/KUBE_CONTEXT/);
  });

  it("is not used when there is no variable, and other variables mean nothing", () => {
    expect(() => parseCliArgs([], { HOME: "/home/me", LLM_MODEL: "x" })).toThrow();
    expect(() => parseCliArgs([], {})).toThrow();
  });

  it("does not hide a --context given without a value: that is a mistake, not a request for the default", () => {
    expect(() => parseCliArgs(["--context"], env)).toThrow(/no value/);
    expect(() => parseCliArgs(["--context", "--verbose"], env)).toThrow(/no value/);
  });

  it("takes a context named like the old placeholder, as any other name", () => {
    expect(parseCliArgs(["--context", "noContextValue"]).context).toBe("noContextValue");
  });
});

// A run is live (the default), or the script only shows a saved run (--replay <file>), or only lists the saved runs
// (--list-runs). The last two need no cluster, no model and no context.
describe("parseRunMode", () => {
  it("is live when nothing asks for another mode", () => {
    expect(parseRunMode([])).toEqual({ kind: "live" });
    expect(parseRunMode(["--context", "minikube", "--verbose", "--no-open"])).toEqual({ kind: "live" });
  });

  it("is a replay of a file with --replay", () => {
    expect(parseRunMode(["--replay", "runs/2026-12-06T14-18-12-345Z.db"])).toEqual({
      kind: "replay",
      file: "runs/2026-12-06T14-18-12-345Z.db",
    });
  });

  it("takes the file wherever --replay is among the other flags", () => {
    expect(parseRunMode(["--no-open", "--replay", "a.db", "--verbose"])).toEqual({ kind: "replay", file: "a.db" });
  });

  it.each([["--replay"], ["--replay", "--no-open"], ["--replay", "--list-runs"]])(
    "throws for %j: --replay needs a file",
    (...args) => {
      expect(() => parseRunMode(args)).toThrow(/replay/);
    },
  );

  it("is a list of the saved runs with --list-runs", () => {
    expect(parseRunMode(["--list-runs"])).toEqual({ kind: "list" });
  });

  it("throws when asked to do both, since they are two different things", () => {
    expect(() => parseRunMode(["--list-runs", "--replay", "a.db"])).toThrow(/one/i);
  });
});
