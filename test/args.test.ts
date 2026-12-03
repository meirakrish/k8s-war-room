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

  it("throws when no arguments are given", () => {
    expect(() => parseCliArgs([])).toThrow();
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
