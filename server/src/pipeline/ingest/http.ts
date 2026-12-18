import type { FetchFn } from "./types.js";

export const USER_AGENT = "Postroom/0.1 (+self-hosted news digest)";
export const FETCH_TIMEOUT_MS = 15_000;

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** GET with a 15s timeout and the Postroom User-Agent. Throws HttpError on a non-2xx answer. */
export async function httpGet(fetchFn: FetchFn, url: string, headers: Record<string, string> = {}, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  const res = await fetchFn(url, {
    method: "GET",
    headers: { "User-Agent": USER_AGENT, ...headers },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    // Only the host goes in the message: query strings may carry search terms or keys.
    let host = url;
    try {
      host = new URL(url).host;
    } catch {
      /* keep raw */
    }
    throw new HttpError(res.status, `HTTP ${res.status} from ${host}`);
  }
  return res;
}

export async function getJson<T = unknown>(fetchFn: FetchFn, url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await httpGet(fetchFn, url, { Accept: "application/json", ...headers });
  return (await res.json()) as T;
}

export async function getText(fetchFn: FetchFn, url: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await httpGet(fetchFn, url, headers);
  return res.text();
}
