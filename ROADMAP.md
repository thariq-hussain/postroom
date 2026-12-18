# Roadmap

Postroom does one person's whole publishing routine today: blog on GitHub, LinkedIn, X, Threads, Instagram and a
Listmonk newsletter. This is where it could go next. Nothing here is promised; it is a map for contributors. Open an
issue to claim something or to suggest a change of direction.

## 🌱 Good first issues

Small, well scoped, and a nice way to learn the codebase.

- **ARM image.** CI builds `linux/amd64` only. Add `linux/arm64` so Postroom runs on a Raspberry Pi or an ARM VM.
- **ntfy notifications.** Send alerts to an [ntfy](https://ntfy.sh) topic as well as Telegram and Web Push.
- **Bluesky as a source.** An ingest adapter that follows accounts or a custom feed.
- **More time zones in Settings.** The picker lists common zones; add a searchable list of every IANA name.
- **Export a post as Markdown.** A button on a post that downloads the article and every social variant as one file.
- **Docs translations.** Translate `docs/SETUP.md` into another language.

## 📣 New places to publish

- **Bluesky** and **Mastodon** publishers (both have open APIs and fit the existing `Publisher` interface).
- **Ghost** and **WordPress** as blog targets, next to the GitHub static site publisher.
- **Medium** or **dev.to** cross-posting with the canonical URL pointing home.
- **Newsletter providers** beyond Listmonk, such as Buttondown or Beehiiv.

## 📡 New places to find stories

- YouTube channels (titles and transcripts), podcasts (episode notes), and arXiv categories.
- Mastodon and Bluesky lists.
- A browser extension that sends the page you are reading to Postroom.

## 🧠 Models and writing

- Local writing models through Ollama or any OpenAI-compatible endpoint (OpenRouter, vLLM, LM Studio).
- A style lab: compare two prompts side by side on the same story before switching.
- Voice training from your own archive, imported from your blog's repo or an RSS export.
- Per-platform A/B tests of hooks, with the winner fed back into the writer.

## 🖼️ Images and video

- A template gallery with a few ready brand styles, and a way to share your own.
- Short vertical video (title cards plus captions) for Reels, Shorts and TikTok.
- Alt text written for every image, checked for length per platform.

## 🛠️ Running it

- One-click deploy templates (for example Coolify, CapRover and Unraid Community Apps).
- A Helm chart for people who run Kubernetes at home.
- Import and export of settings, so a setup can be copied to a new server.
- First-run setup wizard in the web app instead of editing `.env`.

## Not planned

- Teams, roles and multi-user approval. Postroom is deliberately for one person.
- Paid ads, DMs and automatic comment replies.
