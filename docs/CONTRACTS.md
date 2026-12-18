# Postroom module map and contracts

Read [ARCHITECTURE.md](ARCHITECTURE.md) first. This file maps the code into areas, lists the functions each area
exports for the others, and fixes the HTTP API between the server and the web UI. Keep these signatures stable when
you change a module, so the pieces keep fitting together.

## Rules for every change

- Workspace: pnpm with `server/` and `web/`. Node 22, TypeScript strict, ESM (`.js` in relative imports).
- Foundation files are shared by everything, so change them with care and say why in your pull request:
  `server/src/db/schema.ts`, `server/src/db/client.ts`, `server/src/config.ts`,
  `server/src/lib/{settings,crypto,logger,events,accounts,text-rules,tz}.ts`, `server/src/jobs/queue.ts`,
  `server/src/providers/{types,registry,fake}.ts`, `server/src/test/db.ts`. Extra data can often go in an existing
  jsonb column instead of a new one.
- Check every library API against the installed `.d.ts` in `node_modules` before using it. Main versions: zod 4,
  drizzle-orm 0.45, pg-boss 12, fastify 5, grammy 1.48, satori 0.65, openai 7, @anthropic-ai/sdk 1.21, React 19,
  Vite 8, Tailwind 4. Add a dependency (`pnpm --filter @postroom/server add <pkg>`, or `--filter @postroom/web`) only
  when it is truly needed.
- No real network calls in tests. Use `fakeProviders()` from `providers/fake.ts` with `configureProviders()`.
  Mock `fetch` with `vi.stubGlobal` or inject a fetch function.
- Tests: vitest, files next to the code as `*.test.ts`. Use `resetTestDb()` from `src/test/db.ts` in `beforeEach`
  and `closeDb()` in `afterAll`. `scripts/dev-db.sh` starts a throwaway local Postgres on port 54329 and prints its URL;
  run the tests with `TEST_DATABASE_URL=postgres://postroom@localhost:54329/postroom_test pnpm --filter @postroom/server test`.
- `pnpm --filter @postroom/server exec tsc --noEmit` and `pnpm --filter @postroom/web typecheck` must pass. CI runs both,
  plus both test suites.
- Safety: nothing posts or sends for real by accident. Every publisher honors `loadConfig().DRY_RUN`,
  `settings.platforms.live[platform]` and the kill switch. Never log secrets: use `logger` and `redact()`. Read secrets
  only through `getSecret(kind)`.
- Time: anything with a clock uses the app time zone from `appTz()` in `lib/tz.ts` (from `TZ`, UTC when unset), never
  a hardcoded zone or offset.
- Writing rules for any generated text: no em dashes (use `checkText`/`autoFixText` from `lib/text-rules.ts`), no
  banned phrases.
- Record notable actions with `recordEvent()`; enqueue follow-up jobs with `enqueue(JOBS.x, data)`.
- LLM calls only through `llmComplete` / `llmJson` from `providers/registry.ts`; images through `generateImage`;
  embeddings through `embedTexts`; web research through `webResearch`.

## Areas and exports

### A. Sources, clustering, scoring, picking

`server/src/pipeline/ingest/**`, `server/src/pipeline/{cluster,score,pick}.ts`, `server/src/db/seed.ts`

```ts
// pipeline/ingest/index.ts
export async function ingestAll(): Promise<{ sources: number; newItems: number }>;   // enqueue-free: loops enabled sources
export async function ingestSource(sourceId: number): Promise<{ newItems: number }>;
// pipeline/cluster.ts
export async function clusterNew(): Promise<{ stories: number }>;                    // items without storyId -> stories
// pipeline/score.ts
export async function scoreNew(): Promise<{ scored: number }>;                       // stories with score null
// pipeline/pick.ts
export async function buildShortlist(): Promise<number[]>;                            // marks top N 'shortlisted', returns story ids (best first)
export async function pickStory(storyId: number, via: "telegram" | "web" | "auto"): Promise<number>; // creates post (drafting), enqueues research.story {postId}; returns postId
export async function skipStory(storyId: number): Promise<void>;
export async function autoConfirmPick(): Promise<number | null>;                      // if gate pick=auto and nothing picked since shortlist, pick the top one
export async function createManualPost(seed: string): Promise<number>;               // idea or URL typed by the user; post with seed, enqueues research.story
// db/seed.ts
export async function seedDefaults(): Promise<void>;                                  // idempotent: default sources if the table is empty
```

### B. Providers and writing

`server/src/providers/{anthropic,openai,gemini,ollama,search,real}.ts`,
`server/src/pipeline/{research,write,edit,newsletter,learn}.ts`, `server/src/pipeline/prompts/**`

```ts
// providers/real.ts
export async function buildRealProviders(): Promise<Providers>;  // reads keys with getSecret(); skips a provider with no key
// pipeline/research.ts
export async function researchPost(postId: number): Promise<void>;     // writes research row; enqueues draft.post {postId}
// pipeline/write.ts
export async function draftPost(postId: number): Promise<void>;        // angle -> outline -> article -> critic -> revise -> variants; sets posts.quality; enqueues image.post {postId}
export async function writeVariants(postId: number, platforms?: Platform[]): Promise<void>;
// pipeline/edit.ts
export async function editPost(postId: number, target: Platform | "article" | "all", instruction: string, via: "telegram" | "web"): Promise<void>; // logs edit_events, bumps versions, revokes approvals
// pipeline/newsletter.ts
export async function draftNewsletter(weekStart?: string): Promise<number | null>;  // null when nothing was published that week; returns newsletter id
export function renderNewsletterHtml(n: { subject: string; preheader: string; bodyMd: string }): string;
// pipeline/learn.ts
export async function learnFromEdits(): Promise<{ rulesAdded: number }>;
export async function voiceExamples(k?: number): Promise<string[]>;   // few-shot samples for prompts
```

### C. Images

`server/src/images/**`, `server/assets/fonts/**`

```ts
// images/index.ts
export async function generatePostImages(postId: number): Promise<void>;   // background(s) + all templated sizes into assets; enqueues review.send {postId}
export async function regenerateImages(postId: number, opts?: { prompt?: string; style?: string }): Promise<void>;
export function mediaPath(relative: string): string;                        // absolute path under MEDIA_DIR
// images/templates.ts
export async function renderTemplate(kind: AssetKind, input: { title: string; kicker?: string; background?: Buffer; slide?: { heading: string; body: string; index: number; total: number } }): Promise<{ png: Buffer; width: number; height: number }>;
```

### D. Approval, publishing, metrics

`server/src/publishers/**`, `server/src/pipeline/{approve,publish,metrics}.ts`

```ts
// pipeline/approve.ts
export async function contentHashFor(postId: number, platform: Platform): Promise<string>;
export async function approvePost(postId: number, opts: { via: "telegram" | "web"; platforms?: Platform[]; at?: Date }): Promise<{ scheduled: { platform: Platform; runAt: Date }[] }>;
export async function revokeApprovals(postId: number, reason: string): Promise<void>;
export async function setSchedule(postId: number, platform: Platform, runAt: Date): Promise<void>;
// pipeline/publish.ts
export async function publishVariant(publicationId: number): Promise<void>; // re-checks approval hash, kill switch, DRY_RUN; idempotent
export async function publishNewsletter(newsletterId: number): Promise<void>;
// pipeline/metrics.ts
export async function pullMetrics(): Promise<{ updated: number }>;
export async function checkAccounts(): Promise<void>;                        // token expiry warnings and refreshes
// publishers/types.ts
export interface Publisher { platform: Platform | "newsletter"; publish(input: PublishInput): Promise<PublishResult>; check?(): Promise<{ ok: boolean; detail: string; expiresAt?: Date }>; metrics?(externalId: string): Promise<Partial<MetricRow>>; }
```

### E. Telegram, HTTP API, phone notifications, boot

`server/src/telegram/**`, `server/src/api/**`, `server/src/push/**`, `server/src/index.ts`, `server/src/jobs/workers.ts`

- `jobs/workers.ts`: `registerAllWorkers()` maps every `JOBS.*` to the functions above; `registerSchedules()` reads the
  cron times from `settings.schedule` and schedules them in the app time zone (`appTz()`).
- `index.ts`: load config, migrate, seed, configure providers (`buildRealProviders`), start the queue and workers
  (unless `DISABLE_JOBS`), start the bot (if a token is set), start Fastify on `PORT` serving `/api/*`, `/media/*` and
  the web build at `WEB_DIST` with SPA fallback. Graceful shutdown.
- Telegram (grammY, long polling, only `TELEGRAM_CHAT_ID` may talk to it): `sendShortlist(storyIds)`, `sendReview(postId)`
  (replaces the older card using `posts.reviewMessageIds`), callback buttons and the reply-to-edit flow, commands
  `/today /queue /write <idea or url> /pause /resume /status /budget /help`. Exports `startBot()`, `stopBot()`,
  `sendShortlist`, `sendReview`, `notify(text)`.
- Review job `review.send {postId}` calls `sendReview`; it also sets the post status to `in_review`.
- Web Push (`push/**`): `pushNotify()` sends to every subscribed device (per-device, per-type switches, quiet hours
  from `settings.notifications` in the app time zone), next to each Telegram message. See [MOBILE.md](MOBILE.md).

### F. Web UI

`web/**`. React 19 + Vite + Tailwind 4 + TanStack Query + React Router. Screens from ARCHITECTURE section 11.
Types for the API live in `web/src/api/types.ts` and the client in `web/src/api/client.ts`, both written from the
table below and `schema.ts`. Demo mode (`VITE_DEMO=1`, or `?demo=1` in dev) runs on mock data from `web/src/api/mock*.ts`
with no server. The dev server proxies `/api`, `/media` and `/.well-known` to `http://localhost:8080`.
`pnpm --filter @postroom/web build` outputs `web/dist`. The visual rules are in [DESIGN.md](DESIGN.md).

## HTTP API

JSON, cookie session auth, all under `/api` unless noted. Field names are the Drizzle column names (camelCase) from
`schema.ts`.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| POST | /auth/login | {password} | {ok} sets cookie |
| POST | /auth/logout | | {ok} |
| GET | /auth/me | | {authenticated: boolean} |
| GET | /dashboard | | {today: {shortlist: Story[], inReview: PostSummary[], scheduled: PubSummary[]}, health: {queue, bot, dryRun, killSwitch}, spend: {day, month, dailyBudget, monthlyBudget}} |
| GET | /stories | ?status=&q=&limit=&offset= | {items: Story[], total} |
| GET | /stories/:id | | Story & {items: Item[]} |
| PATCH | /stories/:id | {angle} | {angle, draftIds} (also updates drafts still being written) |
| POST | /stories/:id/pick | | {postId} |
| POST | /stories/:id/skip | | {ok} |
| POST | /posts | {seed} | {postId} |
| GET | /posts | ?status=&limit=&offset= | {items: PostSummary[], total} |
| GET | /posts/:id | | Post & {variants, assets, research, approvals, publications, quality} |
| PATCH | /posts/:id | {title?, bodyMd?, seoDescription?, tags?} | Post (revokes approvals) |
| PATCH | /posts/:id/variants/:platform | {body?, extras?, enabled?} | Variant (revokes approvals) |
| POST | /posts/:id/edit | {target, instruction} | {ok} (AI edit, async) |
| POST | /posts/:id/images/regenerate | {prompt?, style?} | {ok} |
| GET | /posts/:id/progress | | pipeline and publish steps for the post |
| GET | /posts/:id/suggested-times | | best time per platform |
| GET | /posts/:id/performance | | metrics for the post |
| PATCH | /assets/:id | {selected} | Asset |
| POST | /posts/:id/approve | {platforms?, at?} | {scheduled} |
| POST | /posts/:id/revoke | | {ok} |
| POST | /posts/:id/skip | | {ok} |
| POST | /posts/:id/retry | | {ok} |
| POST | /publications/:id/retry | | {ok} (only failed; unknown needs confirm=true) |
| POST | /publications/:id/reschedule | {at} | {ok} |
| POST | /publications/:id/clear | | {ok} |
| POST | /publications/clear-failed | | {ok} |
| POST | /publications/:id/mark-published | {url?} | {ok} |
| GET | /publications/:id/manage | | what can be done to a live post on its platform |
| POST | /publications/:id/edit-live | {text} | {ok, message} |
| POST | /publications/:id/delete-live | | {ok} |
| GET | /queue | | {items: PubSummary[]} upcoming + recent |
| POST | /share/preview | {title?, text?, url?} | what a shared link would become |
| POST | /share | {title?, text?, url?} | {postId} |
| GET | /sources | | Source[] |
| POST | /sources | {kind,name,url,config?,weight?} | Source |
| PATCH | /sources/:id | partial | Source |
| DELETE | /sources/:id | | {ok} |
| POST | /sources/:id/test | | {items: {title,url}[]} (fetch only, no save) |
| GET | /newsletters | | Newsletter[] |
| GET | /newsletters/:id | | Newsletter & {html} |
| PATCH | /newsletters/:id | {subject?, preheader?, bodyMd?} | Newsletter |
| POST | /newsletters/:id/approve | | {ok} |
| POST | /newsletters/:id/cancel | | {ok} |
| POST | /newsletters/:id/test | | {ok} (sends a test to you) |
| POST | /newsletters/draft | | {id \| null} |
| GET | /listmonk/overview, /listmonk/lists, /listmonk/subscribers, /listmonk/campaigns | | Listmonk data for the Newsletter screens |
| GET | /accounts | | PublicAccount[] (never secrets) |
| PUT | /accounts/:kind | {secret: Record<string,string>, meta?} | PublicAccount |
| POST | /accounts/:kind/check | | {ok, detail} |
| POST | /accounts/:kind/test | | {ok, detail} |
| DELETE | /accounts/:kind | | {ok} |
| GET | /oauth/info | | per platform: ready, redirect URL |
| PUT | /oauth/:platform/app | {clientId, clientSecret, origin} | {ok, redirectUri} (saves the developer app) |
| DELETE | /oauth/:platform/app | | {ok} |
| GET | /oauth/:platform/start | | redirect to the platform's sign-in |
| GET | /oauth/:platform/callback | (no auth; single-use state) | redirect back to /accounts |
| GET | /settings | | Settings |
| PUT | /settings/:key | value | Settings |
| GET | /analytics | ?days=30 | {byPlatform, topPosts, series} |
| GET | /website | | site numbers (analytics, search) |
| GET | /activity | ?limit=&level= | {items: Event[]} |
| GET | /usage | ?days=30 | {byDay, byPurpose, total} |
| POST | /control/run/:job | | {ok} (ingest, shortlist, newsletter) |
| POST | /control/pause | {paused} | {ok} |
| POST | /control/kill-switch | {on} | {ok} |
| GET | /health | (no auth) | {ok, db, queue, bot, storage, tz} |
| GET | /push/key | | {publicKey} (VAPID) |
| GET | /push/devices | | PushDevice[] (never the endpoint or keys) |
| POST | /push/subscribe | {subscription, deviceName?, prefs?} | PushDevice |
| POST | /push/unsubscribe | {endpoint} | {ok, removed} |
| PATCH | /push/devices/:id | {deviceName?, prefs?} | PushDevice |
| DELETE | /push/devices/:id | | {ok} |
| POST | /push/test | {id?} | {ok, sent, failed, removed} |
| GET | /healthz | (no auth, outside /api) | same as /api/health |
| GET | /media/* | (outside /api; no auth for assets with a public link, else auth) | file |
| GET | /.well-known/assetlinks.json | (no auth, outside /api) | Digital Asset Links for the Android app |

For rows that only describe their body or reply in words, `server/src/api/*.ts` and `web/src/api/types.ts` have the
exact shapes; `server/src/api/web-contract.test.ts` checks that the two agree.
