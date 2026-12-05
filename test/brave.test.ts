import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { braveSearch } from "../src/web/brave.ts";

// A real response from Brave's web search, recorded once, so these tests need no network and no key.
const recorded = readFileSync(join(import.meta.dirname, "fixtures", "brave-search.json"), "utf8");
const query = 'nginx mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)';
const apiKey = "secret-key-123";

/** A `fetch` that answers every request with the same response, and remembers how it was called. */
const answering = (body: string, status = 200) =>
  vi.fn(async (..._args: Parameters<typeof fetch>) => new Response(body, { status }));

describe("braveSearch", () => {
  it("turns the recorded response into title, url and snippet", async () => {
    const results = await braveSearch(query, { apiKey, fetch: answering(recorded) });
    expect(results).toHaveLength(5);
    expect(results[1]).toEqual({
      title: expect.stringContaining("client_temp"),
      url: expect.stringMatching(/^https:\/\/stackoverflow\.com\/questions\/70446840\//),
      snippet: expect.any(String),
    });
  });

  it("returns only title, url and snippet for each result", async () => {
    const [first] = await braveSearch(query, { apiKey, fetch: answering(recorded) });
    expect(Object.keys(first!).sort()).toEqual(["snippet", "title", "url"]);
  });

  it("removes the HTML markup Brave puts in snippets", async () => {
    const results = await braveSearch(query, { apiKey, fetch: answering(recorded) });
    for (const { snippet } of results) expect(snippet).not.toMatch(/<\/?[a-z][^>]*>/i);
    expect(results[0]!.snippet).toContain("just change the files permissions");
  });

  it("asks Brave's web search endpoint, with the query encoded and the key in the token header", async () => {
    const fetchMock = answering(recorded);
    await braveSearch(query, { apiKey, fetch: fetchMock });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0] as unknown as [string | URL, RequestInit];
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe("https://api.search.brave.com/res/v1/web/search");
    expect(url.searchParams.get("q")).toBe(query);
    expect(new Headers(init.headers).get("X-Subscription-Token")).toBe(apiKey);
  });

  it("keeps the key out of the URL", async () => {
    const fetchMock = answering(recorded);
    await braveSearch(query, { apiKey, fetch: fetchMock });
    expect(String(fetchMock.mock.calls[0]![0])).not.toContain(apiKey);
  });

  it("throws with the status code when Brave says no, and never shows the key", async () => {
    const error = await braveSearch(query, { apiKey, fetch: answering("rate limited", 429) }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("429");
    expect((error as Error).message).not.toContain(apiKey);
  });

  it("returns an empty list when the response has no results", async () => {
    expect(await braveSearch(query, { apiKey, fetch: answering(JSON.stringify({ web: { results: [] } })) })).toEqual(
      [],
    );
  });

  it("returns an empty list when the response has no web section at all", async () => {
    expect(await braveSearch(query, { apiKey, fetch: answering(JSON.stringify({ type: "search" })) })).toEqual([]);
  });

  it("skips a result that has no title or no url", async () => {
    const body = JSON.stringify({
      web: {
        results: [
          { title: "Has both", url: "https://example.com/a", description: "ok" },
          { url: "https://example.com/b", description: "no title" },
          { title: "No url", description: "no url" },
        ],
      },
    });
    const results = await braveSearch(query, { apiKey, fetch: answering(body) });
    expect(results.map((r) => r.title)).toEqual(["Has both"]);
  });

  it("gives an empty snippet when a result has no description", async () => {
    const body = JSON.stringify({ web: { results: [{ title: "T", url: "https://example.com" }] } });
    expect(await braveSearch(query, { apiKey, fetch: answering(body) })).toEqual([
      { title: "T", url: "https://example.com", snippet: "" },
    ]);
  });
});
