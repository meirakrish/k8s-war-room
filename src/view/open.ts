// The script opens the view in the browser when it starts, with the link that carries this run's token, so nobody has to
// copy the link from the terminal. It opens nothing but the view's own address, and it never goes through a shell.
import { spawn as nodeSpawn } from "node:child_process";

const OWN_HOSTS = new Set(["127.0.0.1", "localhost"]);

/**
 * The command that opens an address in the default browser on this system, or undefined if the address is not the view's
 * own (plain http, on this machine). The address is one argument, never read by a shell.
 */
export function browserCommand(
  url: string,
  platform: NodeJS.Platform,
): { command: string; args: string[] } | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" || !OWN_HOSTS.has(parsed.hostname)) {
    return undefined;
  }

  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "win32") return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
  return { command: "xdg-open", args: [url] };
}

/**
 * Starts the browser's opener and lets go of it, so the script neither waits for it nor ends with it. Returns whether it
 * tried: false for an address that is not the view's own, or an opener that could not be started. An opener that turns out
 * not to exist (a machine with no browser) fails later, and that is swallowed too: the link is printed anyway.
 */
export function openInBrowser(
  url: string,
  options: { platform?: NodeJS.Platform; spawn?: typeof nodeSpawn } = {},
): boolean {
  const run = browserCommand(url, options.platform ?? process.platform);
  if (!run) {
    return false;
  }
  try {
    const child = (options.spawn ?? nodeSpawn)(run.command, run.args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Whether to open the browser: yes, unless `--no-open` is given or WAR_ROOM_OPEN is 0, false, no or off. */
export function wantsBrowser(args: readonly string[], env: Record<string, string | undefined>): boolean {
  if (args.includes("--no-open")) {
    return false;
  }
  return !["0", "false", "no", "off"].includes((env.WAR_ROOM_OPEN ?? "").trim().toLowerCase());
}
