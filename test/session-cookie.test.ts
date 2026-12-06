import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryBoard } from "../src/board/memory.ts";
import { startViewServer } from "../src/view/server.ts";

// The page keeps this run's token only in memory, and takes it out of the address bar, so a reload used to lose it and the
// link had to be opened again. Now the first visit with the token sets a session cookie, and a later visit to the page
// without the token is sent back to the link with it. The page itself is not changed: it still reads the token from the
// address. The cookie is HttpOnly (the page's script cannot read it) and SameSite=Strict (a browser does not send it for a
// request that another site starts), so another site cannot use it to learn the token.
const NAME = "war_room_session";
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function start() {
  const server = await startViewServer(createMemoryBoard(), 0, { context: "minikube", model: "qwen3.5:9b" });
  closers.push(server.close);
  return { ...server, port: Number(new URL(server.url).port) };
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  cookies: string[];
}

/** One request, with exactly the headers given, that does not follow a redirect. */
function get(port: number, path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            cookies: res.headers["set-cookie"] ?? [],
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("the first visit, with the token in the address", () => {
  it("serves the page and sets the session cookie", async () => {
    const server = await start();

    const reply = await get(server.port, `/?token=${server.token}`);

    expect(reply.status).toBe(200);
    expect(reply.text).toContain("<title>k8s war room</title>");
    expect(reply.cookies).toHaveLength(1);
    expect(reply.cookies[0]).toMatch(new RegExp(`^${NAME}=`));
  });

  it("makes the cookie HttpOnly and SameSite=Strict, for the whole site", async () => {
    const server = await start();

    const [cookie] = (await get(server.port, `/?token=${server.token}`)).cookies;

    expect(cookie).toMatch(/;\s*HttpOnly/i);
    expect(cookie).toMatch(/;\s*SameSite=Strict/i);
    expect(cookie).toMatch(/;\s*Path=\//i);
  });

  it("makes it a session cookie: no Max-Age or Expires, so it ends when the browser is closed, and no Domain", async () => {
    const server = await start();

    const [cookie] = (await get(server.port, `/?token=${server.token}`)).cookies;

    expect(cookie).not.toMatch(/max-age|expires|domain/i);
  });

  it("does not put the token anywhere in the page", async () => {
    const server = await start();

    const reply = await get(server.port, `/?token=${server.token}`);

    expect(reply.text).not.toContain(server.token);
  });

  it("sets no cookie for a wrong token, and still serves the page", async () => {
    const server = await start();

    const reply = await get(server.port, `/?token=${"0".repeat(32)}`);

    expect(reply.status).toBe(200);
    expect(reply.cookies).toEqual([]);
  });

  it.each(["", "abc", "TOKEN"])("sets no cookie for the token %j", async (token) => {
    const server = await start();
    expect((await get(server.port, `/?token=${token}`)).cookies).toEqual([]);
  });

  it("sets no cookie when the request names another Host, so a page on another name cannot start a session", async () => {
    const server = await start();

    const reply = await get(server.port, `/?token=${server.token}`, { host: "evil.example" });

    expect(reply.cookies).toEqual([]);
  });
});

describe("a reload, with the cookie and without the token", () => {
  it("is sent back to the address with the token, which the page then takes out again", async () => {
    const server = await start();

    const reply = await get(server.port, "/", { cookie: `${NAME}=${server.token}` });

    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe(`/?token=${server.token}`);
  });

  it("is not kept by the browser: the redirect says no-store", async () => {
    const server = await start();

    const reply = await get(server.port, "/", { cookie: `${NAME}=${server.token}` });

    expect(reply.headers["cache-control"]).toMatch(/no-store/);
  });

  it("ends in the page when the redirect is followed, with no loop", async () => {
    const server = await start();
    const cookie = `${NAME}=${server.token}`;

    const first = await get(server.port, "/", { cookie });
    const second = await get(server.port, first.headers.location!, { cookie });

    expect(second.status).toBe(200);
    expect(second.text).toContain("<title>k8s war room</title>");
  });

  it("works with the cookie among others", async () => {
    const server = await start();

    const reply = await get(server.port, "/", { cookie: `theme=dark; ${NAME}=${server.token}; other=1` });

    expect(reply.status).toBe(302);
  });

  it("is not sent anywhere when the request names another Host: the cookie belongs to this address only", async () => {
    const server = await start();

    const reply = await get(server.port, "/", { host: "evil.example", cookie: `${NAME}=${server.token}` });

    expect(reply.status).toBe(200);
    expect(reply.headers.location).toBeUndefined();
  });

  it("is served as the page with no redirect, as before, when the cookie is wrong or from another run", async () => {
    const server = await start();

    for (const value of ["0".repeat(32), "", "garbage"]) {
      const reply = await get(server.port, "/", { cookie: `${NAME}=${value}` });
      expect(reply.status).toBe(200);
      expect(reply.headers.location).toBeUndefined();
    }
  });

  it("is served as the page, as before, with no cookie and no token: it can read but not approve", async () => {
    const server = await start();

    const reply = await get(server.port, "/");

    expect(reply.status).toBe(200);
    expect(reply.cookies).toEqual([]);
    expect(reply.headers.location).toBeUndefined();
  });

  it("is not sent back when the address already has a valid token", async () => {
    const server = await start();

    const reply = await get(server.port, `/?token=${server.token}`, { cookie: `${NAME}=${server.token}` });

    expect(reply.status).toBe(200);
  });
});

describe("the cookie and the rest of the server", () => {
  it("is never set or acted on by the API paths", async () => {
    const server = await start();

    for (const path of ["/api/board", "/api/pods", "/api/run"]) {
      const reply = await get(server.port, `${path}?token=${server.token}`, { cookie: `${NAME}=${server.token}` });
      expect(reply.status).toBe(200);
      expect(reply.cookies).toEqual([]);
      expect(reply.headers.location).toBeUndefined();
    }
  });

  it("does not let the cookie approve anything: approving still needs the token in a header", async () => {
    const server = await start();
    const reply = await new Promise<Reply>((resolve, reject) => {
      const body = JSON.stringify({ proposalTask: "x" });
      const req = http.request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/api/approve",
          method: "POST",
          headers: {
            host: `127.0.0.1:${server.port}`,
            "content-type": "application/json",
            "content-length": String(body.length),
            cookie: `${NAME}=${server.token}`,
          },
        },
        (res) => {
          let text = "";
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text, cookies: [] }));
        },
      );
      req.on("error", reject);
      req.end(body);
    });

    expect(reply.status).toBe(403);
  });

  it("answers a POST to / with 405, as before, whatever cookie it has", async () => {
    const server = await start();
    expect((await get(server.port, "/", { cookie: `${NAME}=${server.token}` }, "POST")).status).toBe(405);
  });

  it("gives each run its own secret, so a cookie from one run is no use to the next", async () => {
    const first = await start();
    const second = await start();

    const reply = await get(second.port, "/", { cookie: `${NAME}=${first.token}` });

    expect(reply.status).toBe(200);
    expect(reply.headers.location).toBeUndefined();
  });
});
