# Setting up Postroom

This is the whole setup, in order. It takes about 30 minutes on any machine that runs Docker with Compose: a Linux
box, a home server or NAS (Unraid, TrueNAS, Synology and the like), or a small cloud VM.

Postroom stays in test mode (`DRY_RUN=true`) the whole time: nothing is posted or emailed until you switch a platform
on yourself.

One habit worth keeping: keys go straight into Postroom's **Accounts** screen, where they are stored encrypted. You
never need to put an API key in a file, a chat or a note.

## 1. What you need

- A machine with Docker and Docker Compose v2.
- A Telegram bot made just for Postroom, and your own Telegram chat id.
- At least one AI key. Anthropic is the main writer; OpenAI and a local Ollama server can stand in for parts of the work.
- Accounts on the platforms you want to post to. You can add them one at a time later.

| What | Why | How it gets into Postroom | Needed |
|---|---|---|---|
| Web password | Logging in to Postroom | You pick it (step 3) | Yes |
| `APP_SECRET` | Encrypts every saved key | You generate it (step 3) | Yes |
| Telegram bot token | Morning shortlist, review cards, approvals, alerts | `.env` (`TELEGRAM_BOT_TOKEN`) | Yes |
| Telegram chat id | Only your chat may talk to the bot | `.env` (`TELEGRAM_CHAT_ID`) | Yes |
| Anthropic key | Writing, scoring, web research | **Accounts** | Yes |
| OpenAI key | Backup writing, embeddings, images | **Accounts** | Optional |
| Gemini key | Background images | **Accounts** | Optional |
| Perplexity key | Backup web research | **Accounts** | Optional |
| NewsAPI key | Extra news source | **Accounts** | Optional |
| GitHub token | Committing articles to your blog repo | **Accounts** (a fine-grained token with contents read and write on the blog repo only) | For the blog |
| LinkedIn, X, Threads, Instagram | Social posts | **Accounts**, with "Sign in with ..." (step 5) or a pasted token | Per platform |
| Listmonk | Newsletter | **Accounts** | For the newsletter |
| Brevo | Delivery and open numbers, when Listmonk sends through Brevo's SMTP relay | **Accounts** | Optional |
| Google Analytics | Article views for the stats screens | **Accounts**, with "Sign in with Google" | Optional |
| Ollama server | Local embeddings and cheap scoring | `.env` (`OLLAMA_URL`) | Optional |

Use a new Telegram bot for Postroom rather than one another program already uses: two programs reading the same bot
take each other's messages.

## 2. Get the code onto your server

Open a terminal on your server (or SSH in) and pick a folder for Postroom. Everything it keeps lives in that folder.

```sh
git clone https://github.com/example-user/postroom.git postroom
cd postroom
cp .env.example .env
```

`docker-compose.yml` is used as it is:

- Data is kept in `./data/media`, `./data/backups` and `./data/db`, next to `docker-compose.yml`. To keep it somewhere
  else (a bigger disk, an array share), set `POSTROOM_DATA=/path/to/postroom-data` in `.env`.
- The web UI is served on port 8085. Change the left number in `ports` if 8085 is taken.
- By default Compose builds the image from source (`postroom:local`). If you would rather use a prebuilt image, set
  `POSTROOM_IMAGE` in `.env`, for example `POSTROOM_IMAGE=ghcr.io/<owner>/<repo>:latest`. The CI workflow publishes
  one on every push to `main`.

## 3. Fill in `.env`

Make the encryption secret and paste the output after `APP_SECRET=`:

```sh
openssl rand -hex 32
```

Keep a copy of it in your password manager. If it is lost, every saved key has to be entered again.

Then set in `.env`:

- `TZ`: your time zone as an IANA name, for example `America/New_York`, `Europe/Berlin` or `Asia/Tokyo`. It defaults
  to `UTC`. See "Time zone" below.
- `POSTGRES_PASSWORD`: any long random string (`openssl rand -hex 24`).
- `TELEGRAM_BOT_TOKEN`: from @BotFather, `/newbot`, a new bot just for Postroom.
- `TELEGRAM_CHAT_ID`: your own chat id (@userinfobot shows it).
- `OLLAMA_URL`: only if you run Ollama, for example `http://192.168.1.20:11434`.
- `PUBLIC_URL`: leave empty for now. Set it later if Postroom gets a public https address (see "Public address").
- `DRY_RUN=true`. Leave it.

Build the image, then make the web password hash. The password is read without showing it and is not saved in your
shell history:

```sh
docker compose build
read -rs PW && docker compose run --rm --no-deps postroom node dist/scripts/hash-password.js "$PW"; unset PW
```

If you set `POSTROOM_IMAGE` to a prebuilt image, run `docker compose pull` instead of `docker compose build`.

Put the printed line in `.env` inside single quotes, because it contains `$` signs that Docker would otherwise eat:

```
ADMIN_PASSWORD='scrypt$...$...'
```

A plain text password also works, but the hash is better.

## 4. Start it

```sh
docker compose up -d
docker compose ps        # postroom and postroom-db should say "running" (healthy after a minute)
```

Open `http://your-server:8085` (your server's name or IP address on the local network) and log in.

On first start Postroom creates its tables, adds a few default sources and makes its own phone notification keys.

## 5. Connect your accounts

Open **Accounts**. Each card says what the account is for. For API keys (Anthropic, OpenAI, Gemini, Perplexity,
NewsAPI, GitHub, Listmonk, Brevo), paste the key and press **Save**. Keys are write-only: Postroom never shows them
again. Empty fields keep what is saved, so to change one key you only fill that one field.

### Social platforms: "Sign in with ..."

LinkedIn, X, Threads and Instagram (and Google Analytics) connect with a sign-in button. Because Postroom runs on your
own server, each platform needs a small developer app of your own, made once:

1. Make a developer app on the platform's developer site (LinkedIn, X, Meta for Threads and Instagram, Google Cloud
   for Analytics). The card in **Accounts** lists the short steps for each.
2. Paste the app's client id and client secret on the card and save. The card then shows the **redirect URL** to
   register in the developer app. It looks like `https://your-address/api/oauth/<platform>/callback`.
3. Add that redirect URL in the developer app's settings.
4. Tap **Sign in with ...** and approve. You come back to **Accounts** with the platform connected.

The redirect URL must be https (Meta insists), but it does not need to be reachable from the internet: only your own
browser follows it. A Tailscale address (see [MOBILE.md](MOBILE.md)) or a Cloudflare Tunnel address (below) both work.
Postroom uses `PUBLIC_URL` when it is https, otherwise the https address you are using when you save the app.

Token lifetimes, and what Postroom does about them:

- **X**: refreshed by itself.
- **Threads and Instagram**: 60-day tokens, refreshed by the daily account check.
- **LinkedIn**: 60-day tokens with no refresh for personal apps. Postroom warns you before they expire; sign in again
  with one tap.

If you would rather not make a developer app, you can paste a token on the same card instead.

## 6. Test every account

On each connected card press **Test**. Test makes one read-only request (for example: list models, read your profile,
Telegram `getMe`). It never posts, and it works while `DRY_RUN=true`. It also fills in ids it learns, like your
LinkedIn person id and Instagram user id.

- Green: done.
- Red with "refused": the key is wrong or expired. Make a new one and paste it.
- Perplexity shows "no free test call": that is expected; it is checked on the first research run.

Then:

- **Settings > Profile**: who you are, your audience, the topics you care about and the ones to avoid. Scoring and
  writing both read it.
- **Settings > Blog**: your blog repo (for example `example-user/example-blog`), branch, file path and frontmatter
  templates.
- **Sources**: press **Test** on each one and turn off any that fail. Add the feeds and subreddits you follow.

## 7. Time zone

Postroom works in one time zone, set by `TZ` in `.env`. Any IANA name works, and daylight saving is handled. If `TZ` is
missing or not a valid zone, Postroom uses UTC.

Everything with a clock follows it: the morning shortlist (06:30 on weekdays by default), the newsletter draft
(Friday 09:00), quiet hours for phone notifications (22:00 to 07:00), what counts as "today", the nightly backup, and
the suggested best posting times. The web UI shows times in the same zone and labels them with the zone's city.

The schedule times themselves are in **Settings > Schedule**. After changing `TZ`, restart with `docker compose up -d`.

## 8. One test day in dry run

Keep `DRY_RUN=true` for at least a day.

1. Send `/status` to your bot. It should answer.
2. Send `/write <a link to an article>` to run one post through.
3. When the card arrives, look at the article, the posts per platform and the images. Approve it.
4. Open **Activity** in Postroom. Every publish should say "dry run" with the request it would have sent. Nothing was posted.
5. The next weekday morning at 06:30 (your time zone) you get the shortlist on Telegram. Do the same with that post.

The other bot commands are `/today`, `/queue`, `/pause`, `/resume`, `/budget` and `/help`.

When a few days look right, go live one platform at a time, blog first. See "Going live" in the [README](../README.md).

To clear the test runs out afterwards, `scripts/cleanup-dry-runs.mjs` lists the dry-run posts, publications and
newsletters and, with `--apply`, deletes them (take a backup first). How to run it is at the top of the script.

## 9. The phone app

Install Postroom on your Android phone and turn on notifications: [MOBILE.md](MOBILE.md). It takes one
`tailscale serve` command on your server and a few taps on the phone.

## Public address (optional)

Instagram and Threads fetch images from a public URL. Postroom first uses the image committed with the blog article,
which your site serves. If that is not available, it serves `/media/...` itself, which needs `PUBLIC_URL` set to a
public https address that reaches Postroom (through a reverse proxy such as Nginx Proxy Manager or Caddy, or the
Cloudflare Tunnel below). Only image files with a public link are served without a login; everything else, including
the web UI, needs the password.

## A web address through Cloudflare (optional)

This puts Postroom at an address like `https://postroom.example.com` without Tailscale and with no ports opened on your
router. It needs a domain on Cloudflare. If your social sign-ins already use a Tailscale redirect URL, they keep
working: the redirect URL is saved with each developer app.

1. In Cloudflare, check that your domain (here `example.com`) is listed under your sites.
2. Zero Trust > Networks > Tunnels > Create a tunnel, type Cloudflared, name it `postroom`. Copy the token from the
   install command it shows (the long string after `--token`). Don't run that command.
3. In the tunnel, add a public hostname: subdomain `postroom`, domain `example.com`, service type `HTTP`, URL
   `postroom:8080`.
4. Zero Trust > Access > Applications > Add an application > Self-hosted, domain `postroom.example.com`. Pick a session
   length you like. Policy: Allow, Include, Emails, your own email address. Login method: one-time PIN, or any identity
   provider you have set up.
5. Add a second self-hosted application for the same domain with the paths `.well-known/assetlinks.json` and
   `api/health`, policy action Bypass, Include Everyone. Google checks the first to confirm the Android app owns the
   address (so its notifications show Postroom's icon, not Chrome's), and the Android app checks the second before it
   opens. Neither shows anything private.
6. Add to `.env` next to `docker-compose.yml`:

   ```sh
   COMPOSE_PROFILES=tunnel
   TUNNEL_TOKEN=<the token from step 2>
   ```

   then `docker compose up -d`. The tunnel shows Healthy in Cloudflare within a minute.

Postroom's own password still applies behind Cloudflare's login.

## Updates

**Building from source** (the default):

```sh
cd /path/to/postroom
git pull
docker compose up -d --build
```

**Prebuilt image** (`POSTROOM_IMAGE` set):

```sh
docker compose pull postroom && docker compose up -d postroom
```

If the image is in a private registry (for example a private fork on GitHub), sign in once with
`docker login ghcr.io -u <your GitHub user>` and a token that has only the `read:packages` scope. Docker keeps the
login on the server, not in this repo.

Database changes apply by themselves on start. A container like Watchtower can pull new images for you; that only
changes the app, never your data or settings, and Postroom stays in test mode until you switch a platform on.

## Backups

Every night at 03:30 (your time zone) Postroom writes a database backup with `pg_dump` (custom format) to
`data/backups/` and keeps 14 days of them. Media files are in `data/media/`. Copy both folders somewhere else now and
then, together with your `APP_SECRET`: without it, the saved account keys in a backup can't be read.

To restore a backup, stop the app first, then:

```sh
docker compose stop postroom
docker compose exec -T postroom-db pg_restore -U postroom -d postroom --clean --if-exists --no-owner < data/backups/postroom-<date>.dump
docker compose start postroom
```
