<div align="center">

<img src="docs/assets/hero.svg" alt="Postroom: find the story, draft every post, you approve" width="100%">

<h3>The self-hosted content studio that finds your stories, drafts every post,<br>and publishes only what you approve.</h3>

<p>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2340FF?style=for-the-badge"></a>
  <img alt="Self-hosted with Docker" src="https://img.shields.io/badge/self--hosted-docker-0D0D12?style=for-the-badge&logo=docker&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-0D0D12?style=for-the-badge&logo=typescript&logoColor=white">
  <img alt="PostgreSQL 16" src="https://img.shields.io/badge/Postgres-16-0D0D12?style=for-the-badge&logo=postgresql&logoColor=white">
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-E4FF3B?style=for-the-badge&labelColor=0D0D12"></a>
</p>

<p>
  <a href="#-quick-start"><b>Quick start</b></a> ·
  <a href="#-what-it-does"><b>Features</b></a> ·
  <a href="#-how-it-works"><b>How it works</b></a> ·
  <a href="docs/SETUP.md"><b>Setup guide</b></a> ·
  <a href="ROADMAP.md"><b>Roadmap</b></a> ·
  <a href="CONTRIBUTING.md"><b>Contribute</b></a>
</p>

</div>

---

Postroom reads the news you care about, picks the stories that fit you, researches them and writes a blog article in
your voice, plus a version for **LinkedIn, X, Threads and Instagram**. It makes on-brand images in every size and sends
you **one card** on your phone or Telegram. Nothing is posted or emailed until you approve it. Once a week it drafts a
newsletter of the best of it.

It runs as one container and one Postgres database on any Docker host: a home server, a NAS or a small VM. Your keys,
drafts and data stay on your hardware.

<br>

## ✦ What it does

<table>
<tr>
<td width="33%" valign="top">

### 📡 Finds the stories
RSS, Reddit, Hacker News, NewsAPI, email newsletters, your GitHub and any link you share from your phone. Duplicates
are merged by meaning, so five sites covering one story become one card.

</td>
<td width="33%" valign="top">

### 🎯 Picks what fits you
Every story is scored 0 to 100 against your topics and audience, with a one-line reason. The profile learns from what
you approve and what you skip.

</td>
<td width="33%" valign="top">

### ✍️ Writes in your voice
Research with sources, an outline, a draft, a critic pass and a revise. Then a separate writer per platform, each with
its own rules, limits and format.

</td>
</tr>
<tr>
<td valign="top">

### 🎨 Makes the images
Background art from the image model you choose, with titles and branding drawn by code so text is never misspelled.
Blog banner, OG card, LinkedIn, X, 4:5 portrait and Instagram carousels.

</td>
<td valign="top">

### ✅ Waits for your yes
Approve from a Telegram card, the web workspace or the installable phone app. Each approval is locked to the exact text
and images you saw. Any edit voids it.

</td>
<td valign="top">

### 📈 Publishes and learns
Blog first (a commit to your site's repo), socials after, each at its own best time. Engagement and site numbers come
back and shape what it suggests next.

</td>
</tr>
</table>

<br>

## ✦ See it

<table>
<tr>
<td width="62%"><img src="docs/samples/banner.png" alt="Blog banner made by Postroom"></td>
<td width="38%" rowspan="2"><img src="docs/samples/carousel-2.png" alt="Instagram carousel slide made by Postroom"></td>
</tr>
<tr>
<td><img src="docs/samples/linkedin.png" alt="LinkedIn image made by Postroom"></td>
</tr>
</table>

<p align="center"><sub>Sample images in the default brand, with a placeholder author.
Try the whole interface with sample data: run the web app and open it with <code>?demo=1</code>.</sub></p>

<br>

## ✦ How it works

<img src="docs/assets/flow.svg" alt="Collect, shortlist, write, approve, publish, learn" width="100%">

<img src="docs/assets/pipeline.svg" alt="The full pipeline: find and shortlist stories, you pick one, Postroom researches, drafts and makes images, you approve, it publishes to your blog and socials, and the numbers tune scoring and feed a weekly newsletter you approve" width="100%">

Every stage is a job in one TypeScript app backed by Postgres, so each step is logged, retried on its own and visible
in the Activity screen. The deep dive is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

<br>

## ✦ Safe by design

| Guard | What it means |
|---|---|
| **Dry run by default** | `DRY_RUN=true` builds every post in full and sends nothing. Each request it would have made is logged. |
| **Three keys to go live** | A platform publishes only when `DRY_RUN=false`, its Live switch is on in Settings, and the kill switch is off. |
| **Approval is a hash** | An approval is tied to the exact text and image hash. Change a word and it has to be approved again. |
| **No double posts** | A publish that times out is marked unknown and never retried by itself. Postroom asks you instead. |
| **Secrets stay secret** | Account keys are encrypted with `APP_SECRET`, never shown again and never written to logs. |

<br>

## ✦ Quick start

You need Docker with Compose, and an Anthropic or OpenAI API key for the writing.

```bash
git clone <this repository's URL> postroom && cd postroom
cp .env.example .env
```

Fill in the few values that matter in `.env`:

```bash
APP_SECRET=        # openssl rand -base64 32   (keep a copy: it encrypts your saved keys)
ADMIN_PASSWORD=    # the web login; a scrypt hash is better than plain text, see docs/SETUP.md
POSTGRES_PASSWORD= # any strong password
TZ=UTC             # your time zone, e.g. America/New_York. Schedules and quiet hours follow it.
DRY_RUN=true       # leave this on until you have watched a few days
```

Then start it:

```bash
docker compose up -d --build
```

Open `http://<your-server>:8085`, sign in, and go to **Accounts** to connect your AI provider and the platforms you
want. Each card says what the key is for and has a **Test** button that makes one read-only request. Data lives in
`./data` (set `POSTROOM_DATA` to move it), with a database backup every night kept for 14 days.

> [!TIP]
> Postroom installs as an app on your phone, with notifications and layouts for phones, tablets and foldables. It
> needs an HTTPS address, which `tailscale serve` or a Cloudflare Tunnel gives you. See [docs/MOBILE.md](docs/MOBILE.md).

The full walkthrough, including Telegram, the blog repo, the newsletter and a public address for Instagram images, is
in **[docs/SETUP.md](docs/SETUP.md)**.

<br>

## ✦ Going live, one platform at a time

1. Run a few days in dry run. Read the cards, drafts and images.
2. In Settings, set your blog repo, branch and templates. Turn on only the blog, set `DRY_RUN=false` and approve one post.
3. Check the article on your site. Then turn on LinkedIn, X, Threads and Instagram, one per day.
4. For the newsletter, connect Listmonk, set your list, turn on its Live switch and approve the weekly draft.

<br>

## ✦ What you can connect

| | Service | Used for |
|:-:|---|---|
| 🧠 | Anthropic, OpenAI | Writing, scoring and research (OpenAI also steps in when a provider runs out of credit) |
| 🧭 | Ollama or OpenAI | Embeddings, so duplicate stories are merged by meaning |
| 🔎 | Anthropic web search, Perplexity | Research with sources |
| 🖼️ | Gemini or OpenAI images | Background art (clean typographic images when off) |
| 📰 | RSS, Reddit, Hacker News, NewsAPI, IMAP | Story sources |
| ✍️ | GitHub | Publishing articles to your static site's repo |
| 📣 | LinkedIn, X, Threads, Instagram | Social posts, with "Sign in with ..." where the platform allows |
| 💌 | Listmonk (and Brevo for delivery numbers) | Weekly newsletter |
| 📊 | Google Analytics, Search Console | Site numbers fed back into scoring and best times |
| 💬 | Telegram, Web Push | Review cards and alerts |

<br>

## ✦ Project layout

```
postroom/
├── server/     API, jobs (pg-boss), Telegram bot, pipeline, publishers, image templates
├── web/        React + Vite workspace and installable phone app (with a demo mode)
├── android/    Optional Android app shell (Trusted Web Activity) built by CI
├── docker/     Container entrypoint
├── scripts/    Dev database, Android build and maintenance scripts
└── docs/       Setup, architecture, module map, design system, mobile
```

<br>

## ✦ Develop

```bash
pnpm install
scripts/dev-db.sh                      # local Postgres 16 on port 54329
pnpm --filter @postroom/server test    # no network needed
pnpm --filter @postroom/web test
pnpm --filter @postroom/server dev     # API, jobs and bot (dry run on)
pnpm --filter @postroom/web dev        # web UI on :5173; add ?demo=1 for sample data
```

New here? [CONTRIBUTING.md](CONTRIBUTING.md) walks you through your first change, and
[docs/CONTRACTS.md](docs/CONTRACTS.md) maps every module. Using an AI coding agent? Point it at
[AGENTS.md](AGENTS.md) first.

<br>

## ✦ Contributing

Postroom is built to be extended: new sources, new platforms, new templates, better writers. Ideas worth picking up
are in [ROADMAP.md](ROADMAP.md), and issues labelled `good first issue` are a gentle way in. Please read the
[Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately as described in [SECURITY.md](SECURITY.md).

<br>

<div align="center">

**MIT licensed.** Built for people who want to write more and post less by hand.

<sub>If Postroom saves you a morning, star the repo so others can find it.</sub>

</div>
