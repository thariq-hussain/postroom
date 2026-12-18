/** Test helpers for pipeline tests: a routed fake fetch that refuses any unexpected URL. */
export type Route = { match: string | RegExp; status?: number; body: string | object | (() => string | object); type?: string };

export function routedFetch(routes: Route[]) {
  const calls: string[] = [];
  const fn = async (input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const route = routes.find((r) => (typeof r.match === "string" ? url.startsWith(r.match) : r.match.test(url)));
    if (!route) throw new Error(`unexpected fetch in test: ${url}`);
    const raw = typeof route.body === "function" ? route.body() : route.body;
    const body = typeof raw === "string" ? raw : JSON.stringify(raw);
    const type = route.type ?? (typeof raw === "string" ? "text/xml" : "application/json");
    return new Response(body, { status: route.status ?? 200, headers: { "content-type": type } });
  };
  return { fetch: fn as unknown as typeof fetch, calls };
}

export function isoAgo(hours: number): string {
  return new Date(Date.now() - hours * 3600_000).toISOString();
}

export function rssFixture(entries: { title: string; link: string; hoursAgo: number; description?: string }[]): string {
  const items = entries
    .map(
      (e) => `<item><title>${e.title}</title><link>${e.link}</link><pubDate>${new Date(Date.now() - e.hoursAgo * 3600_000).toUTCString()}</pubDate><description>${e.description ?? ""}</description></item>`,
    )
    .join("");
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture</title><link>https://example.com</link>${items}</channel></rss>`;
}
