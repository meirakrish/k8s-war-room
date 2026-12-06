import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { browserCommand, openInBrowser, wantsBrowser } from "../src/view/open.ts";

// The script opens the view in the browser when it starts, with the link that carries this run's token, so nobody has to
// copy the link from the terminal. It never opens anything but the view's own address, and it never goes through a shell.
const link = "http://127.0.0.1:5555/?token=0123456789abcdef0123456789abcdef";

/** A stand-in for child_process.spawn that remembers how it was called. */
function fakeSpawn(behavior: "starts" | "throws" | "fails later" = "starts") {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  const spawn = vi.fn((..._args: unknown[]) => {
    if (behavior === "throws") throw new Error("spawn failed");
    if (behavior === "fails later") queueMicrotask(() => child.emit("error", new Error("ENOENT")));
    return child;
  });
  return { spawn: spawn as never, calls: spawn.mock.calls, child };
}

describe("browserCommand", () => {
  it("is `open` on a Mac", () => {
    expect(browserCommand(link, "darwin")).toEqual({ command: "open", args: [link] });
  });

  it("is `xdg-open` on Linux and on other systems that are not a Mac or Windows", () => {
    expect(browserCommand(link, "linux")).toEqual({ command: "xdg-open", args: [link] });
    expect(browserCommand(link, "freebsd")).toEqual({ command: "xdg-open", args: [link] });
  });

  it("is the Windows URL handler on Windows, which needs no shell to read an address with an ampersand in it", () => {
    expect(browserCommand(link, "win32")).toEqual({ command: "rundll32", args: ["url.dll,FileProtocolHandler", link] });
  });

  it("gives the address as a single argument, whatever is in it", () => {
    const odd = "http://127.0.0.1:5555/?token=abc&x=$(id)";
    expect(browserCommand(odd, "darwin")!.args).toEqual([odd]);
  });

  it.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://evil.example/",
    "http://evil.example:5555/",
    "http://127.0.0.1.evil.example:5555/",
    "ftp://127.0.0.1/",
    "not a url",
    "",
    "-a Calculator",
  ])("gives nothing for %j: only the view's own address is opened", (url) => {
    expect(browserCommand(url, "darwin")).toBeUndefined();
  });

  it.each(["http://127.0.0.1:5555/", "http://localhost:5555/?token=abc", "http://127.0.0.1:80/"])(
    "accepts %s",
    (url) => {
      expect(browserCommand(url, "darwin")).toBeDefined();
    },
  );
});

describe("openInBrowser", () => {
  it("starts the browser's opener with the address, and says it tried", () => {
    const { spawn, calls } = fakeSpawn();

    expect(openInBrowser(link, { platform: "darwin", spawn })).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe("open");
    expect(calls[0]![1]).toEqual([link]);
  });

  it("does not use a shell, and lets go of the opener, so the script does not wait for it or end with it", () => {
    const { spawn, calls, child } = fakeSpawn();

    openInBrowser(link, { platform: "darwin", spawn });

    expect(calls[0]![2]).toMatchObject({ detached: true, stdio: "ignore" });
    expect(calls[0]![2]).not.toHaveProperty("shell", true);
    expect(child.unref).toHaveBeenCalled();
  });

  it("starts nothing for an address that is not the view's own, and says so", () => {
    const { spawn, calls } = fakeSpawn();

    expect(openInBrowser("https://evil.example/", { platform: "darwin", spawn })).toBe(false);
    expect(calls).toEqual([]);
  });

  it("says it could not, instead of failing, when the opener cannot be started", () => {
    const { spawn } = fakeSpawn("throws");
    expect(openInBrowser(link, { platform: "darwin", spawn })).toBe(false);
  });

  it("does not crash the script when the opener turns out not to exist, as on a machine with no browser", async () => {
    const { spawn } = fakeSpawn("fails later");

    expect(openInBrowser(link, { platform: "linux", spawn })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5)); // an unhandled `error` event would throw here
  });
});

describe("wantsBrowser", () => {
  it("is yes by default", () => {
    expect(wantsBrowser([], {})).toBe(true);
    expect(wantsBrowser(["--context", "minikube", "--verbose"], { HOME: "/home/me" })).toBe(true);
  });

  it("is no with --no-open", () => {
    expect(wantsBrowser(["--no-open"], {})).toBe(false);
    expect(wantsBrowser(["--context", "minikube", "--no-open"], {})).toBe(false);
  });

  it.each(["0", "false", "no", "off", "FALSE", "No", " 0 "])("is no when WAR_ROOM_OPEN is %j", (value) => {
    expect(wantsBrowser([], { WAR_ROOM_OPEN: value })).toBe(false);
  });

  it.each(["1", "true", "yes", "on", "", "anything"])("is still yes when WAR_ROOM_OPEN is %j", (value) => {
    expect(wantsBrowser([], { WAR_ROOM_OPEN: value })).toBe(true);
  });

  it("lets the flag win over the variable, so one run can be told not to open", () => {
    expect(wantsBrowser(["--no-open"], { WAR_ROOM_OPEN: "1" })).toBe(false);
  });
});
