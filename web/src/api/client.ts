import type {
  ImagesRun,
  AudienceOverview,
  CampaignAnalytics,
  NlCampaign,
  NlList,
  NlListInput,
  NlSubscriber,
  NlSubscriberDetail,
  NlSubscriberPage,
  NlSubscriberStatus,
  AccountKind,
  AccountTestResult,
  Analytics,
  PostPerformance,
  WebsiteReport,
  Asset,
  Dashboard,
  EditTarget,
  EventRow,
  Newsletter,
  NewsletterDetail,
  Paged,
  Platform,
  SuggestedTimes,
  Post,
  PublicAccount,
  OAuthInfo,
  OAuthPlatform,
  PostDetail,
  DraftProgress,
  PostSummary,
  ManageInfo,
  PubSummary,
  PushDevice,
  PushType,
  RunJob,
  Settings,
  SettingsKey,
  Source,
  SourceKind,
  Story,
  StoryWithItems,
  Usage,
  Variant,
  VariantExtras,
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

// ---------- demo mode ----------

const DEMO_KEY = "postroom-demo";

/** Demo mode: ?demo=1 in the URL (remembered for the tab) or VITE_DEMO=1 at build time. */
export function isDemo(): boolean {
  if (import.meta.env.VITE_DEMO === "1") return true;
  if (typeof window === "undefined") return false;
  try {
    const q = new URLSearchParams(window.location.search).get("demo");
    if (q === "1") sessionStorage.setItem(DEMO_KEY, "1");
    if (q === "0") sessionStorage.removeItem(DEMO_KEY);
    return sessionStorage.getItem(DEMO_KEY) === "1";
  } catch {
    return false;
  }
}

// ---------- 401 handling ----------

let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

// ---------- core request ----------

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (typeof b.message === "string") return b.message;
    if (typeof b.error === "string") return b.error;
  }
  if (typeof body === "string" && body.length > 0 && body.length < 300) return body;
  return fallback;
}

export async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  if (isDemo()) {
    const { mockRequest } = await import("./mock");
    return mockRequest<T>(method, path, body);
  }
  const headers: Record<string, string> = { accept: "application/json" };
  if (method !== "GET") headers["x-postroom"] = "1";
  if (body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: "include",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Could not reach the Postroom server. Check that it is running.");
  }
  const text = await res.text();
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (res.status === 401) {
    if (!path.startsWith("/auth/")) unauthorizedHandler?.();
    throw new ApiError(401, errorMessage(parsed, "Please sign in again."), parsed);
  }
  if (!res.ok) {
    throw new ApiError(res.status, errorMessage(parsed, `Request failed (${res.status})`), parsed);
  }
  return parsed as T;
}

// ---------- endpoints (docs/CONTRACTS.md HTTP API table) ----------

export const api = {
  // auth
  login: (password: string) => request<{ ok: boolean }>("POST", "/auth/login", { password }),
  logout: () => request<{ ok: boolean }>("POST", "/auth/logout"),
  me: () => request<{ authenticated: boolean }>("GET", "/auth/me"),

  // dashboard and stories
  dashboard: () => request<Dashboard>("GET", "/dashboard"),
  stories: (p: { status?: string; q?: string; sort?: "score" | "newest"; top?: "1"; limit?: number; offset?: number } = {}) =>
    request<Paged<Story> & { topCutoff?: number }>("GET", `/stories${qs(p)}`),
  story: (id: number) => request<StoryWithItems>("GET", `/stories/${id}`),
  editStoryAngle: (id: number, angle: string) => request<{ angle: string | null; draftIds: number[] }>("PATCH", `/stories/${id}`, { angle }),
  pickStory: (id: number) => request<{ postId: number }>("POST", `/stories/${id}/pick`),
  skipStory: (id: number) => request<{ ok: boolean }>("POST", `/stories/${id}/skip`),

  // posts
  createPost: (seed: string) => request<{ postId: number }>("POST", "/posts", { seed }),
  /** Something shared to Postroom from the phone's share sheet. */
  share: (body: { title?: string | null; text?: string | null; url?: string | null }) =>
    request<{ postId: number; reused: boolean }>("POST", "/share", body),
  /** status may list several, comma separated. */
  posts: (p: { status?: string; q?: string; limit?: number; offset?: number } = {}) =>
    request<Paged<PostSummary>>("GET", `/posts${qs(p)}`),
  post: (id: number) => request<PostDetail>("GET", `/posts/${id}`),
  postProgress: (id: number) => request<DraftProgress>("GET", `/posts/${id}/progress`),
  patchPost: (id: number, body: { title?: string; bodyMd?: string; seoDescription?: string; tags?: string[]; slug?: string }) =>
    request<Post>("PATCH", `/posts/${id}`, body),
  patchVariant: (id: number, platform: Platform, body: { body?: string; extras?: VariantExtras; enabled?: boolean }) =>
    request<Variant>("PATCH", `/posts/${id}/variants/${platform}`, body),
  editPost: (id: number, target: EditTarget, instruction: string) =>
    request<{ ok: boolean }>("POST", `/posts/${id}/edit`, { target, instruction }),
  regenerateImages: (id: number, body: { prompt?: string; style?: string }) =>
    request<{ ok: boolean; run?: ImagesRun }>("POST", `/posts/${id}/images/regenerate`, body),
  patchAsset: (id: number, selected: boolean) => request<Asset>("PATCH", `/assets/${id}`, { selected }),
  suggestedTimes: (id: number) => request<SuggestedTimes>("GET", `/posts/${id}/suggested-times`),
  approve: (id: number, body: { platforms?: Platform[]; at?: string; times?: Partial<Record<Platform, string>> }) =>
    request<{ scheduled: { platform: Platform; runAt: string }[]; artFirst?: boolean }>("POST", `/posts/${id}/approve`, body),
  revoke: (id: number) => request<{ ok: boolean }>("POST", `/posts/${id}/revoke`),
  skipPost: (id: number) => request<{ ok: boolean }>("POST", `/posts/${id}/skip`),
  /** Start a post that stopped again from the step that failed. */
  retryPost: (id: number) => request<{ ok: boolean; message: string }>("POST", `/posts/${id}/retry`),

  // queue
  retryPublication: (id: number, confirm = false) =>
    request<{ ok: boolean }>("POST", `/publications/${id}/retry`, confirm ? { confirm: true } : {}),
  /** Move one scheduled publication. The approval stands because the content does not change. */
  reschedulePublication: (id: number, at: string) => request<{ ok: boolean; runAt: string }>("POST", `/publications/${id}/reschedule`, { at }),
  /** For an "unknown" publication the user found live on the platform. */
  markPublished: (id: number, url?: string) => request<{ ok: boolean }>("POST", `/publications/${id}/mark-published`, url ? { url } : {}),
  /** Take a failed, cancelled or unknown publication off the queue. Nothing changes on the platform. */
  clearPublication: (id: number, confirm = false) =>
    request<{ ok: boolean; message: string }>("POST", `/publications/${id}/clear`, confirm ? { confirm: true } : {}),
  /** Clear several failed publications at once. Unknown ones are skipped. */
  clearFailed: (ids: number[]) => request<{ cleared: number; skipped: number }>("POST", "/publications/clear-failed", { ids }),
  queue: () => request<{ items: PubSummary[] }>("GET", "/queue"),
  /** Edit and delete for a post that already went out, where its platform allows it. */
  manageInfo: (id: number) => request<ManageInfo>("GET", `/publications/${id}/manage`),
  editLive: (id: number, text: string) => request<{ ok: boolean; message: string }>("POST", `/publications/${id}/edit-live`, { text }),
  deleteLive: (id: number) => request<{ ok: boolean; message: string }>("POST", `/publications/${id}/delete-live`, { confirm: true }),

  // sources
  sources: () => request<Source[]>("GET", "/sources"),
  createSource: (body: { kind: SourceKind; name: string; url: string; config?: Record<string, unknown>; weight?: number }) =>
    request<Source>("POST", "/sources", body),
  patchSource: (id: number, body: Partial<Pick<Source, "name" | "url" | "weight" | "enabled" | "config" | "kind">>) =>
    request<Source>("PATCH", `/sources/${id}`, body),
  deleteSource: (id: number) => request<{ ok: boolean }>("DELETE", `/sources/${id}`),
  testSource: (id: number) => request<{ items: { title: string; url: string }[] }>("POST", `/sources/${id}/test`),

  // newsletter
  newsletters: () => request<Newsletter[]>("GET", "/newsletters"),
  newsletter: (id: number) => request<NewsletterDetail>("GET", `/newsletters/${id}`),
  patchNewsletter: (id: number, body: { subject?: string; preheader?: string; bodyMd?: string; listIds?: number[] | null; sendAt?: string | null }) =>
    request<Newsletter>("PATCH", `/newsletters/${id}`, body),
  approveNewsletter: (id: number) => request<{ ok: boolean }>("POST", `/newsletters/${id}/approve`),
  cancelNewsletter: (id: number) => request<{ ok: boolean }>("POST", `/newsletters/${id}/cancel`),
  /** Sends one test to the test address in settings, never anyone else. */
  testNewsletter: (id: number) => request<{ ok: boolean; message: string; sentAt: string }>("POST", `/newsletters/${id}/test`),

  // newsletter audience and stats (Listmonk)
  nlOverview: () => request<AudienceOverview>("GET", "/listmonk/overview"),
  nlLists: () => request<NlList[]>("GET", "/listmonk/lists"),
  createNlList: (body: NlListInput) => request<NlList>("POST", "/listmonk/lists", body),
  updateNlList: (id: number, body: NlListInput) => request<NlList>("PUT", `/listmonk/lists/${id}`, body),
  nlSubscribers: (p: { q?: string; listId?: number; status?: NlSubscriberStatus; page?: number; perPage?: number } = {}) =>
    request<NlSubscriberPage>("GET", `/listmonk/subscribers${qs(p)}`),
  nlSubscriber: (id: number) => request<NlSubscriberDetail>("GET", `/listmonk/subscribers/${id}`),
  addNlSubscriber: (body: { email: string; name: string; listIds: number[] }) => request<NlSubscriber>("POST", "/listmonk/subscribers", body),
  setNlMembership: (id: number, body: { action: "add" | "remove" | "unsubscribe"; listIds: number[] }) =>
    request<NlSubscriberDetail>("PUT", `/listmonk/subscribers/${id}/lists`, body),
  blocklistNlSubscriber: (id: number) => request<NlSubscriberDetail>("POST", `/listmonk/subscribers/${id}/blocklist`),
  nlCampaigns: () => request<NlCampaign[]>("GET", "/listmonk/campaigns"),
  nlCampaign: (id: number) => request<CampaignAnalytics>("GET", `/listmonk/campaigns/${id}`),
  draftNewsletter: () => request<{ id: number | null }>("POST", "/newsletters/draft"),

  // accounts
  accounts: () => request<PublicAccount[]>("GET", "/accounts"),
  saveAccount: (kind: AccountKind, secret: Record<string, string>, meta?: Record<string, unknown>) =>
    request<PublicAccount>("PUT", `/accounts/${kind}`, meta ? { secret, meta } : { secret }),
  checkAccount: (kind: AccountKind) => request<{ ok: boolean; detail: string }>("POST", `/accounts/${kind}/check`),
  testAccount: (kind: AccountKind) => testAccount(kind),
  deleteAccount: (kind: AccountKind) => request<{ ok: boolean }>("DELETE", `/accounts/${kind}`),

  // sign-in buttons (OAuth). The client secret goes to Postroom only and is never sent back.
  oauthInfo: (origin: string) => request<OAuthInfo>("GET", `/oauth/info${qs({ origin })}`),
  saveOAuthApp: (platform: OAuthPlatform, body: { clientId?: string; clientSecret?: string; origin: string }) =>
    request<{ ok: boolean; redirectUri: string }>("PUT", `/oauth/${platform}/app`, body),
  deleteOAuthApp: (platform: OAuthPlatform) => request<{ ok: boolean }>("DELETE", `/oauth/${platform}/app`),
  /** A full-page visit: the server sends the browser on to the platform's own sign-in page. */
  oauthStartUrl: (platform: OAuthPlatform) => `/api/oauth/${platform}/start`,

  // settings
  settings: () => request<Settings>("GET", "/settings"),
  putSetting: <K extends SettingsKey>(key: K, value: Settings[K]) => request<Settings>("PUT", `/settings/${key}`, value),

  // insight
  analytics: (days = 30) => request<Analytics>("GET", `/analytics${qs({ days })}`),
  performance: (postId: number) => request<PostPerformance>("GET", `/posts/${postId}/performance`),
  website: (days = 28, refresh = false) => request<WebsiteReport>("GET", `/website${qs(refresh ? { days, refresh: 1 } : { days })}`),
  activity: (p: { limit?: number; level?: string } = {}) => request<{ items: EventRow[] }>("GET", `/activity${qs(p)}`),
  usage: (days = 30) => request<Usage>("GET", `/usage${qs({ days })}`),

  // control
  runJob: (job: RunJob) => request<{ ok: boolean }>("POST", `/control/run/${job}`),
  killSwitch: (on: boolean) => request<{ ok: boolean }>("POST", "/control/kill-switch", { on }),
  pause: (paused: boolean) => request<{ ok: boolean }>("POST", "/control/pause", { paused }),

  // phone notifications (Web Push)
  pushKey: () => request<{ publicKey: string }>("GET", "/push/key"),
  pushSubscribe: (subscription: PushSubscriptionJSON, deviceName?: string) =>
    request<PushDevice>("POST", "/push/subscribe", { subscription, ...(deviceName ? { deviceName } : {}) }),
  pushUnsubscribe: (endpoint: string) => request<{ ok: boolean; removed: number }>("POST", "/push/unsubscribe", { endpoint }),
  pushDevices: () => request<PushDevice[]>("GET", "/push/devices"),
  patchPushDevice: (id: number, body: { deviceName?: string; prefs?: Partial<Record<PushType, boolean>> }) =>
    request<PushDevice>("PATCH", `/push/devices/${id}`, body),
  deletePushDevice: (id: number) => request<{ ok: boolean }>("DELETE", `/push/devices/${id}`),
  pushTest: (id?: number) => request<{ ok: boolean; sent: number; failed: number; removed: number }>("POST", "/push/test", id ? { id } : {}),
};

/**
 * Test one account with a real, read-only call: POST /accounts/:kind/test answers {ok, detail, skipped?, filled?}.
 * Servers without that route fall back to the older /check ({ok, detail}). Either way the answer
 * comes back as {ok, detail} with a readable detail line.
 */
async function testAccount(kind: AccountKind): Promise<{ ok: boolean; detail: string; skipped?: boolean; filled?: string[] }> {
  let r: AccountTestResult;
  try {
    r = await request<AccountTestResult>("POST", `/accounts/${kind}/test`);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405)) {
      const old = await request<{ ok: boolean; detail: string }>("POST", `/accounts/${kind}/check`);
      return { ok: Boolean(old.ok), detail: old.detail || (old.ok ? "Works." : "The check failed.") };
    }
    // A failed test can come back as an error status with the reason in the body.
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 401) {
      const b = (e.body ?? {}) as Partial<AccountTestResult>;
      return { ok: false, detail: b.error || b.detail || e.message };
    }
    throw e;
  }
  const ok = Boolean(r?.ok);
  const detail = (ok ? r.detail : r.error || r.detail) || (ok ? "Works. The test call went through." : "The test call failed.");
  return { ok, detail, ...(r.skipped ? { skipped: true } : {}), ...(r.filled?.length ? { filled: r.filled } : {}) };
}

/** URL for an asset image. Assets are served by the server under /media/<path>. */
export function mediaUrl(a: Pick<Asset, "path">): string {
  const p = a.path;
  if (p.startsWith("data:") || p.startsWith("http://") || p.startsWith("https://") || p.startsWith("/")) return p;
  return `/media/${p.split("/").map(encodeURIComponent).join("/")}`;
}
