# Postroom: architecture

Postroom is a self-hosted content studio for one person. It finds stories, researches them, writes a blog article and
social posts in your voice, makes the images, asks for your approval, publishes to your blog and social accounts, and
drafts a weekly newsletter. It runs as one app container plus Postgres on any Docker host.

This file is the design reference. [CONTRACTS.md](CONTRACTS.md) maps the modules and the HTTP API,
[SETUP.md](SETUP.md) is the install guide and [DESIGN.md](DESIGN.md) is the visual design system.

---

## 1. Goals and rules

Goals
- One morning decision: the post arrives on Telegram (and the phone app), ready, and one tap publishes it.
- An approval gate at every stage that matters, each one configurable.
- Runs fully on your own hardware. The only outside calls are the AI providers you choose and the platforms it posts to.
- Everything in one place: one database, one app, one log.

Hard rules (enforced in code, not only in prompts)
1. **Nothing public goes out without an approval record.** Every publish job checks for an approval row tied to the exact text and image hash. If the content changed after approval, the approval is void.
2. **Dry run is on by default.** Publishers log the exact request they would send and return a fake link. Real posting is switched on per platform in Settings, and only when `DRY_RUN=false` and the kill switch is off.
3. **No double posts.** Each (post, platform) has one publication row with an idempotency key. If a platform call times out, the row is marked `unknown` and Postroom asks you instead of retrying blindly.
4. **Secrets never sit in code, prompts or logs.** API keys and tokens are entered in the Accounts screen and stored encrypted.
5. **Writing rules:** no em dashes, no stock AI phrases, no claims without a source. Checked by code after every draft.

Non-goals
- Multi-user or team approval.
- Paid ads, DMs or comment replies.

---

## 2. What each part does

| Area | Postroom |
|---|---|
| Sources | RSS feeds, Reddit, Hacker News, NewsAPI, newsletters by email (IMAP), your own GitHub, and links you share or type in. Per-source weight and filters, managed in a screen |
| Dedupe | URL match plus meaning match (embeddings), so one story covered by 5 sites becomes one cluster with 5 sources |
| Relevance | Every story scored 0 to 100 against your topic profile, with a one-line reason. The profile is editable and learns from what you approve and skip |
| Summary | Short summary plus "why it matters to you" and the angle you could take |
| Research | Research step with web search (Anthropic web search or Perplexity), keeps every source URL and quote it used |
| Article | Draft in your voice, built from your past articles and your edits. Outline first, then draft, then a critic pass (facts, tone, banned phrases, length), then one revise |
| Social copy | A separate writer per platform with its own rules and limits: LinkedIn (hook, link in first comment), X (single post or thread), Threads, Instagram (caption plus carousel text) |
| Images | Background art from an image model in one fixed brand style, then title and branding drawn by code (always readable, never misspelled). Every size made: blog banner, OG card, LinkedIn, X, 4:5 portrait, Instagram carousel slides |
| Approval | Telegram card with preview and buttons (Approve, Edit, New image, Platforms, Schedule, Skip). Edit by replying in words. Full web workspace and phone app for deeper edits |
| Blog publish | GitHub commit with a configurable repo, path and frontmatter template. SEO description, OG image, canonical URL, reading time, tags |
| Social publish | Adapters per platform with retries, rate limits, per-platform scheduling and dry run. Links saved back to the post |
| Newsletter | Weekly issue drafted from the week's posts and top stories, approval gate, then sent as a Listmonk campaign |
| Tokens | One Accounts screen: "Sign in with ..." for the social platforms, test, expiry date, auto refresh where the platform allows, warnings before expiry |
| Notifications | Telegram and Web Push: morning shortlist, review card, success with links, and one clear alert naming the failed step |
| Analytics | Metrics pulled per publication (where the API allows) plus site numbers (Google Analytics, Search Console), shown per post and per topic, fed back into scoring and best posting times |
| Storage | Local Postgres in the stack, with a nightly backup |

---

## 3. Pipeline

```
 Sources ──► Ingest ──► Dedupe/Cluster ──► Score ──► [Gate 1: Pick] ──► Research
                                                                         │
   Publish ◄── Schedule ◄── [Gate 3: Approve] ◄── Images ◄── [Gate 2*] ◄─ Draft (article + socials)
      │
      └──► Report (Telegram links) ──► Metrics ──► Weekly newsletter ──► [Gate 4: Approve issue] ──► Send
```

All times below are in the app time zone (`TZ` in `.env`, UTC when unset) and can be changed in Settings.

| # | Stage | What happens | Gate (default) |
|---|---|---|---|
| 1 | Ingest | Every 2 hours: fetch all enabled sources, normalise to `items` | none |
| 2 | Cluster | Embed title and summary, join items within a similarity threshold into one `story` | none |
| 3 | Score | LLM scores each new story against the topic profile; reason and suggested angle saved | none |
| 4 | Pick | 06:30 on weekdays: top 3 stories sent to Telegram and the phone. You tap one, or "auto" picks the top one | **Gate 1**: `auto` or `manual` (default `auto` with a 30 min window to swap) |
| 5 | Research | Web research on the picked story; sources and key facts saved | none |
| 6 | Draft | Outline, article, critic pass, revise; then one variant per platform | **Gate 2**: off by default (you approve at Gate 3 anyway) |
| 7 | Images | Background art per brand style, templates rendered for every size | part of Gate 3 |
| 8 | Approve | Telegram card, web workspace or phone app. Approve all, per platform, edit, new image, schedule, skip | **Gate 3**: always on for public posting |
| 9 | Schedule | Each platform at its own time slot (configurable, with suggested best times), or now | none |
| 10 | Publish | Blog commit first; socials after the blog URL is live | none |
| 11 | Report | Telegram and push message with every link | none |
| 12 | Metrics | Pull likes, comments, impressions where the APIs allow | none |
| 13 | Newsletter | Friday 09:00: draft issue from the week | **Gate 4**: always on |

Manual entry points
- "Write about this" with a URL (Telegram `/write`, the web, or Android's share sheet), which skips stages 1 to 4.
- "Write about this idea" with free text, for posts about your own projects.

---

## 4. Components

One Node.js process with four roles, plus Postgres.

```
┌──────────────────────── postroom container ─────────────────────────┐
│  web UI (React, built static, installable as a phone app)            │
│  API (Fastify, REST)                                                 │
│  worker (pg-boss jobs: ingest, score, research, draft, image, ...)   │
│  telegram bot (grammY, long polling: no public URL needed)           │
└───────────────┬──────────────────────────────────────────────────────┘
                │
        ┌───────▼────────┐      optional: Ollama on your network
        │ Postgres 16    │      (embeddings, cheap scoring)
        └────────────────┘
```

Stack
- TypeScript everywhere, Node 22, pnpm workspace: `server/` and `web/`.
- Fastify, Drizzle ORM, pg-boss for jobs and schedules (durable, retries, no Redis).
- zod for every external payload and every LLM output.
- grammY for Telegram (long polling, so it works behind NAT).
- React + Vite + Tailwind + TanStack Query for the UI, a service worker for Web Push.
- Satori + resvg for image templates (HTML/CSS to PNG, no browser needed).
- Providers behind interfaces: `LLMProvider` (Anthropic, OpenAI, Ollama), `EmbeddingProvider` (Ollama `nomic-embed-text`, OpenAI), `ImageProvider` (OpenAI images, Gemini), `SearchProvider` (Anthropic web search, Perplexity).
- `android/`: a small Trusted Web Activity shell that opens your Postroom address as an app (see [MOBILE.md](MOBILE.md)).

Default model tiers (changeable in Settings > Models)
- Fast (scoring and summaries): a small, cheap model, or local Ollama to keep it free.
- Writer (research, drafts and the critic): a mid-size model.
- Flagship (optional, long articles): the largest model.

---

## 5. Data model (Postgres)

The tables, in short. `server/src/db/schema.ts` is the source of truth.

```
sources          id, kind(rss|reddit|hn|newsapi|email|github|manual), name, url, config jsonb,
                 weight, enabled, last_fetched_at, last_error
items            id, source_id, url (unique), canonical_url, title, summary, author,
                 published_at, raw jsonb, embedding real[], story_id, created_at
stories          id, title, summary, score, score_reason, angle, status
                 (new|shortlisted|picked|skipped|drafted|published|archived),
                 topic_tags text[], first_seen_at, picked_at
research         id, story_id, notes, facts jsonb[{claim, source_url, quote}], created_at
posts            id, story_id null, kind(article|social_only), title, slug, body_md,
                 seo_description, tags, status(draft|in_review|approved|scheduled|publishing|
                 published|failed|skipped), quality jsonb, version, created_at
variants         id, post_id, platform(blog|linkedin|x|threads|instagram), body,
                 extras jsonb (first_comment, thread[], carousel[]), char_count,
                 enabled, version
post_steps       per-post pipeline progress (research, draft, images, ...)
assets           id, post_id, kind(background|banner|og|linkedin|x|portrait|carousel_n),
                 path, width, height, sha256, prompt, provider
approvals        id, post_id, scope(all|platform), platform null, content_hash,
                 approved_by(telegram|web), approved_at, revoked_at
publications     id, variant_id, platform, idempotency_key (unique), status
                 (pending|publishing|published|failed|unknown), external_id, url,
                 request jsonb (redacted), response jsonb (redacted), error, dry_run,
                 published_at
metrics          id, publication_id, captured_at, impressions, likes, comments,
                 reposts, clicks
newsletters      id, week_start, subject, body_md, status, listmonk_campaign_id,
                 approved_at, sent_at
voice_samples    id, source(blog|edit|manual), text, created_at
edit_events      id, post_id, platform, before, after, created_at  (learning loop)
accounts         id, kind, display_name, secret_enc bytea, meta jsonb,
                 expires_at, status(ok|expiring|expired|error), last_checked_at
settings         key, value jsonb   (profile, gates, schedules, live switch per platform,
                 budgets, models, brand, blog, newsletter, notifications)
events           id, at, actor(system|telegram|web), type, entity, entity_id, data jsonb
usage            id, at, provider, model, input_tokens, output_tokens, images, cost_usd
sessions         web login sessions
push_subscriptions  one row per phone or browser with notifications on, with its per-type switches
```

---

## 6. Jobs and schedules (pg-boss, app time zone)

| Job | When | Notes |
|---|---|---|
| `ingest.all` | every 2h | fans out `ingest.source` per source; a failing source never stops the others |
| `cluster.new` | after ingest | embeddings in batches |
| `score.new` | after cluster | budget-capped per day |
| `pick.daily` | 06:30 Mon to Fri | sends the shortlist |
| `pick.autoconfirm` | after the swap window | if Gate 1 is `auto` and nothing was picked, takes the top story |
| `highlight.shortlist` | after the shortlist | marks the key lines and finds a source image for each story |
| `share.read` | on share | reads a link shared from the phone into a new post |
| `research.story` | on pick | |
| `draft.post` | after research | outline, draft, critic, revise, variants |
| `revise.variants` | on edit | rewrites only the platforms named |
| `image.post` | after draft | background, then all templates |
| `review.send` | after image | Telegram card and push notification |
| `publish.variant` | on approve or schedule | per platform, idempotent |
| `metrics.pull` | every 6h | per publication |
| `metrics.site` | daily 05:15 | site numbers (analytics, search) |
| `accounts.check` | daily 05:00 | expiry warnings, refresh where allowed |
| `approvals.check` | hourly | finds stuck publishes and scheduled posts whose approval no longer matches |
| `newsletter.draft` | Fri 09:00 | only when the newsletter is enabled |
| `newsletter.send` | after Gate 4 | |
| `learn.voice` | Sun 03:00 | turns the week's edits into proposed voice rules (applied on approval) |
| `backup.db` | daily 03:30 | `pg_dump` to the backups folder, keep 14 days |

Retries: 3 with backoff for fetch, LLM and image jobs. Publishing never auto-retries after an ambiguous error (rule 3).

---

## 7. Writing system

Inputs to every draft: topic profile, voice rules, 3 to 5 voice samples picked by similarity, research facts with sources, platform rules.

Steps
1. **Angle**: one sentence on what you add that the source articles do not (your own projects and experience, from the profile).
2. **Outline**: headings and the point of each.
3. **Draft** article in Markdown with the frontmatter fields the blog needs.
4. **Critic** (separate call, strict JSON): unsupported claims, tone drift, banned phrases, em dashes, length, weak hook. Score 0 to 100 per check.
5. **Revise** once using the critic notes. Code then runs the hard checks again (em dash, banned phrases, length) and fixes or flags.
6. **Variants**: one writer call per platform with that platform's rules:
   - LinkedIn: hook in the first 2 lines, short paragraphs, no link in the body, link and a short line in `first_comment` (added to the end of the post when your LinkedIn app has no comment access), 3 hashtags max.
   - X: one post up to 280 chars, or a thread of up to 6 posts when the story needs it; link in the last post.
   - Threads: 500 chars, conversational, link at the end.
   - Instagram: caption up to 2,200 chars, hashtags at the end, plus 5 to 7 carousel slides (title, key points, takeaway, "full article, link in bio").
7. Every output is validated with zod; a failed shape is retried once with the error.

Learning loop: when you edit a variant (web or Telegram), the before and after are saved. Weekly, a job proposes rule changes ("cut the first sentence when it restates the headline") and you approve them.

---

## 8. Images

- `brand` settings: palette, fonts, logo, background style prompt, and "never" list.
- Background art: the image provider makes one 16:9 and one 4:5 abstract or scene image from the article's key idea plus the brand style. No text requested from the model.
- Templates (Satori, JSX-like): title, tag, small logo, author line. Sizes: banner 1920x1080, OG 1200x630, LinkedIn 1200x627, X 1600x900, portrait 1080x1350, carousel slides 1080x1350.
- With no image key, clean typographic images are made from the brand alone.
- Approve or "New image" from Telegram; pick from several backgrounds in the web view.
- Public hosting for Instagram and Threads (they fetch images by URL): images are committed with the blog post, so they are served from the blog; the publisher waits until the image URL answers 200. Fallback: a public `/media/<sha>.jpg` route, which needs `PUBLIC_URL`.

---

## 9. Publishing adapters

Each adapter implements a `Publisher`: `publish(input)`, and where the platform allows, `check()` and `metrics(externalId)`. Dry run wraps all of them.

| Platform | Method | Notes |
|---|---|---|
| Blog | GitHub API: one commit with article file + images | repo, branch, path template and frontmatter template set in Settings. Then waits for the site URL to return 200 (any static host that deploys from the repo) |
| LinkedIn | Posts API with image upload; first comment via the comments API | member token from "Sign in with LinkedIn"; expiry tracked |
| X | API v2 create post, media upload, threads by reply chain | OAuth 2.0 user token with refresh; API usage and cost tracked in `usage` |
| Threads | Graph API: create container, then publish; carousel supported | long-lived token, refreshed by the daily check |
| Instagram | Graph API: container (or carousel children), then publish; permalink fetched | Business or Creator account; image URLs must be public |
| Newsletter | Listmonk API: create campaign (draft), then send or schedule after Gate 4 | list ids in Settings |

Order on approve: blog first, then socials once the blog URL is live, each at its slot. A failure on one platform does not block the others; the report lists each result.

---

## 10. Telegram bot

Only the configured chat id (`TELEGRAM_CHAT_ID`) is answered; every other chat is ignored and logged.

Messages
- **Morning shortlist**: 3 stories, each with score, reason and source count. Buttons: `Pick 1`, `Pick 2`, `Pick 3`, `None today`, `Write about...`.
- **Review card** (when ready): banner image, article title and first lines, then one message per platform preview. Buttons: `Approve all`, `Edit`, `New image`, `Platforms` (toggle each on or off), `Schedule` (now, best times, tomorrow), `Skip`.
- **Edit**: reply in words ("shorter, mention the benchmark"). Postroom revises only the variants you name (or all), and sends a fresh card. The old card is marked replaced.
- **Report**: links for every platform; failures named by step with a `Retry` button only where safe.
- **Alerts**: account expiring, source failing for 3 runs in a row, budget near cap.
- **Commands**: `/today`, `/queue`, `/write <url or idea>`, `/pause`, `/resume`, `/status`, `/budget`, `/help`.

---

## 11. Web screens

1. **Today**: pipeline status for today's post, next scheduled items, alerts.
2. **Inbox**: scored stories (cluster view with all sources), filters by topic and score, Pick or Skip, "Write about this".
3. **Post workspace**: article editor with live preview; research facts and sources; per-platform previews with character count and rule checks; quality report; image picker; approve per platform or all; history of versions.
4. **Queue**: scheduled and published posts per platform; reschedule, retry or clear.
5. **Published**: every post with links and metrics; best topics and formats.
6. **Website**: site numbers from your analytics.
7. **Newsletter**: issue editor, preview, send a test, approve and send; lists and subscribers.
8. **Sources**: add, test, weight, enable, last error.
9. **Accounts**: sign in or paste keys for each platform and provider, test, expiry.
10. **Activity**: audit log of every event and every outbound request (redacted).
11. **Usage**: AI and API spend per day and per purpose.
12. **Settings**: profile, gates, schedule, platforms (live switches), models, writing rules, budgets, brand, blog, newsletter, phone app.

Login: one password (scrypt hash or plain text in `ADMIN_PASSWORD`) and a session cookie. Meant for your LAN and Tailscale; if you expose it, put it behind an access layer such as Cloudflare Access.

---

## 12. Security

- `APP_SECRET` (env) derives the AES-256-GCM key for `accounts.secret_enc`. Secrets are write-only in the UI.
- Log redaction for tokens, keys and auth headers in pino and in `publications.request`.
- The Telegram bot answers only the configured chat id.
- LLM inputs from the web are treated as data: prompts wrap source text in delimiters and the writer is told to ignore instructions inside it; outputs only ever become drafts, never actions.
- Outbound calls only to configured hosts.
- OAuth sign-ins use a single-use state (and PKCE for X); the callback needs no session but only accepts that state.

---

## 13. Deployment

```
docker compose up -d     # postroom + postgres (+ optional cloudflared)
```
- Data: `${POSTROOM_DATA:-./data}/{db,media,backups}` next to `docker-compose.yml`.
- Image: `${POSTROOM_IMAGE:-postroom:local}`. Compose builds from source unless you set a prebuilt image; CI publishes `ghcr.io/<owner>/<repo>:latest`.
- Env (see `.env.example`): `APP_SECRET`, `ADMIN_PASSWORD`, `POSTGRES_PASSWORD`, `TZ` (any IANA zone, default UTC), `PUBLIC_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `DRY_RUN`, optional `OLLAMA_URL`, `VAPID_*`, `ANDROID_*`, `COMPOSE_PROFILES`/`TUNNEL_TOKEN`.
- Reaching it: on your LAN at `http://your-server:8085`; over Tailscale with `tailscale serve` (HTTPS, needed for the phone app); or at a public address through a Cloudflare Tunnel or your own reverse proxy, behind an access layer.
- Health: `/healthz` and `/api/health` (no login) report the database, jobs, bot, storage and the app time zone. The image is multi-stage and drops to a non-root user.

---

## 14. Defaults you can change

| Decision | Default |
|---|---|
| Blog repo and format | Set in Settings > Blog; checked before the first real publish |
| Public URL for OAuth callbacks and media | Empty; the https address you use is taken for sign-ins |
| Posting days and cadence | Shortlist on weekdays, one post a day |
| Newsletter | Listmonk, drafted Friday 09:00 (skipped in a week with nothing published); turn it off in Settings > Newsletter |
| AI providers | Anthropic for writing; Gemini or OpenAI for images; Ollama or OpenAI for embeddings |
| Audience time zones for best times | New York, London and India, until you set your own in Settings > Schedule |
