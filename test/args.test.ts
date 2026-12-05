import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/args.ts";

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
