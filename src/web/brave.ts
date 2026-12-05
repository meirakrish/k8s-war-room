const BRAVE_URL = "https://api.search.brave.com/res/v1/web/search";

const stripHtmlRegex = (html: string): string => {
  return html.replace(/<[^>]*>/g, "");
};

interface BraveSearchResult {
  title: string;
  url: string;
  snippet: string;
}
const MAX_SNIPPET_SIZE = 1000;
export const MAX_QUERY_LENGTH = 200;

async function braveGet(query: string, apiKey: string, _fetch?: typeof fetch): Promise<any[]> {
  const url = new URL(BRAVE_URL);
  url.searchParams.set("q", query);

  const response = await (_fetch || fetch)(url, {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Subscription-Token": apiKey,
    },
  });

  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}`);
  }

  const jsonBody = await response.json();

  if (!jsonBody) {
    return [];
  }

  if (!jsonBody.web) {
    return [];
  }

  if (!jsonBody.web.results) {
    return [];
  }

  return jsonBody.web.results;
}

export const braveSearch = async (
  query: string,
  _opts: { apiKey: string; fetch?: typeof fetch },
): Promise<BraveSearchResult[]> => {
  const res = [];

  if (query.length === 0) {
    throw new Error(`No query found for ${query}`);
  }

  if (query.length > MAX_QUERY_LENGTH) {
    throw new Error(`Query length is ${MAX_QUERY_LENGTH}`);
  }

  const results = await braveGet(query, _opts.apiKey, _opts.fetch);

  for (const sl of results) {
    if (typeof sl.title === "undefined" || typeof sl.url === "undefined") {
      continue;
    }

    const _sl = {
      title: sl.title as string,
      url: sl.url as string,
      snippet: stripHtmlRegex(sl.description || "").slice(0, MAX_SNIPPET_SIZE - 1),
    };

    res.push(_sl);
  }

  return res;
};
