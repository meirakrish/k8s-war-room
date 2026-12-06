// A session for the page. The page keeps this run's token only in memory and takes it out of the address bar, so a reload
// used to lose it. The first visit with the token sets a session cookie, and a later visit to the page without the token is
// sent back to the link with it. The cookie is HttpOnly (the page's script cannot read it) and SameSite=Strict (a browser
// does not send it for a request another site starts), so another site cannot use it to learn the token. The cookie only
// brings the token back to the page: approving still needs the token in a header.
import { timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "war_room_session";

/** Whether the secret given is the token, compared in constant time. */
export const sameSecret = (given: unknown, token: string): boolean => {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** The value of one cookie in a Cookie header, or undefined. */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

/** Whether the Host header is this server's own address, on its own port. */
export function isOwnHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

/** The header that sets the session cookie. No Max-Age or Expires, so it ends when the browser is closed. */
export const sessionCookie = (token: string): string => `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`;
