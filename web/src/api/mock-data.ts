/* Sample data for the demo mode (?demo=1). Everything here is invented for review purposes. */
import type {
  Asset,
  AssetKind,
  EventRow,
  Item,
  Newsletter,
  Post,
  PublicAccount,
  Publication,
  Research,
  Settings,
  Source,
  Story,
  Variant,
} from "./types";

const H = 3_600_000;
const D = 24 * H;
export const now = () => Date.now();
export const iso = (msFromNow: number) => new Date(now() + msFromNow).toISOString();

export function defaultSettings(): Settings {
  return {
    profile: {
      name: "Alex Rivera",
      oneLiner:
        "Builds AI agents and automations. Runs a self-hosted homelab with local models and a small agent team. Writes for builders who want AI that actually works.",
      audience: "Builders, automation engineers, technical founders and product people working with AI.",
      topics: [
        { name: "AI agents and multi-agent systems", weight: 1, keywords: ["agent", "agentic", "MCP", "tool use", "orchestration"] },
        { name: "Workflow automation", weight: 0.9, keywords: ["automation", "workflow", "Zapier", "Make"] },
        { name: "Self-hosted and local AI", weight: 0.9, keywords: ["Ollama", "local LLM", "vLLM", "self-hosted", "open weights"] },
        { name: "New AI models and tools for builders", weight: 0.8, keywords: ["Claude", "OpenAI", "Gemini", "release", "API"] },
        { name: "Homelab and infrastructure", weight: 0.6, keywords: ["Docker", "Kubernetes", "Tailscale", "homelab"] },
        { name: "Open-source AI projects", weight: 0.6, keywords: ["open source", "GitHub", "Hugging Face", "release notes"] },
        { name: "Practical AI tips and how-tos", weight: 0.7, keywords: ["how to", "guide", "tips", "prompt"] },
      ],
      avoid: ["gaming", "celebrity", "lifestyle", "crypto price moves", "politics", "your employer's confidential work"],
      voiceRules: [
        "Write in first person as a builder who has tried things, not as a commentator.",
        "Plain, direct sentences. Short paragraphs.",
        "Concrete over abstract: name the tool, the number, the setup.",
        "Give one clear takeaway the reader can use today.",
        "Never use em dashes. Use commas, colons, parentheses or a new sentence.",
        "No hype words and no stock AI phrases.",
      ],
      bannedPhrases: [
        "game-changer",
        "game changer",
        "delve",
        "in today's fast-paced",
        "landscape",
        "revolutionize",
        "unlock the power",
        "harness the power",
        "it's not just",
        "buckle up",
        "let's dive in",
        "dive into",
        "the future is here",
        "seamless",
        "elevate",
        "tapestry",
        "testament to",
        "in conclusion",
      ],
      ownProjects: [
        "Atlas: a small multi-agent setup for research tasks",
        "A self-hosted homelab running local models",
      ],
    },
    gates: { pick: "auto", pickAutoConfirmMinutes: 30, draftReview: false, publishApproval: true, newsletterApproval: true },
    schedule: {
      ingestCron: "0 */2 * * *",
      shortlistCron: "30 6 * * 1-5",
      newsletterCron: "0 9 * * 5",
      shortlistSize: 3,
      minScoreToShortlist: 55,
      slots: { blog: ["09:00"], linkedin: ["09:30"], x: ["10:00", "18:00"], threads: ["12:30"], instagram: ["19:00"] },
      audience: [
        { tz: "America/New_York", label: "New York", weight: 0.4 },
        { tz: "Europe/London", label: "London", weight: 0.3 },
        { tz: "Asia/Kolkata", label: "India", weight: 0.3 },
      ],
      audienceConfirmed: false,
    },
    platforms: {
      enabled: { blog: true, linkedin: true, x: true, threads: true, instagram: true },
      live: { blog: false, linkedin: false, x: false, threads: false, instagram: false },
      killSwitch: false,
    },
    models: {
      fast: { provider: "anthropic", model: "claude-haiku-5-5" },
      writer: { provider: "anthropic", model: "claude-sonnet-5-5" },
      flagship: { provider: "anthropic", model: "claude-opus-5-5" },
      embeddings: { provider: "ollama", model: "nomic-embed-text" },
      image: { provider: "gemini", model: "gemini-nano-banana-3" },
      search: { provider: "anthropic" },
    },
    budgets: { dailyUsd: 3, monthlyUsd: 40 },
    brand: {
      background: "#0E0F12",
      foreground: "#F4F1EA",
      accent: "#7CF2C2",
      muted: "#8A8F98",
      fontFamily: "Inter",
      handle: "example.com",
      imageStyle:
        "Minimal dark editorial illustration, soft volumetric light, subtle grain, one clear central subject, deep charcoal background with a mint green accent, no text, no logos, no people's faces",
      imageNever: ["text", "letters", "logos", "watermarks", "robots with glowing eyes", "brains"],
    },
    blog: {
      siteUrl: "https://example.com",
      repo: "example-user/example-blog",
      branch: "main",
      articlePathTemplate: "content/articles/{slug}.md",
      imagePathTemplate: "public/images/{slug}.png",
      articleUrlTemplate: "{siteUrl}/articles/{slug}",
      imageUrlTemplate: "{siteUrl}/images/{slug}.png",
      frontmatterTemplate:
        "---\ntitle: \"{title}\"\ndescription: \"{description}\"\ndate: '{date}'\nimage: /images/{slug}.png\n---\n",
      waitForLiveMinutes: 15,
    },
    newsletter: { enabled: true, listIds: [3], fromEmail: "digest@example.com", name: "The Weekly Digest", testEmail: "", signoff: "Reply to this email and it comes straight to me.", signature: "" },
    writing: { draftTier: "flagship", criticTier: "flagship", readInstagram: true, art: "approve" },
    runtime: { paused: false },
    notifications: { quietHours: { enabled: true, start: "22:00", end: "07:00" }, urgentDuringQuiet: true, strongStories: { enabled: true, maxPerDay: 4 } },
  };
}

export function sampleSources(): Source[] {
  const base = { config: {}, consecutiveFailures: 0, lastError: null, createdAt: iso(-60 * D) };
  return [
    { ...base, id: 1, kind: "rss", name: "AI Notes (example blog)", url: "https://ai-notes.example.com/feed.xml", weight: 1.3, enabled: true, lastFetchedAt: iso(-1.2 * H) },
    { ...base, id: 2, kind: "hn", name: "Hacker News (AI and self-hosting)", url: "https://hn.algolia.com/api/v1/search?tags=story", weight: 1, enabled: true, lastFetchedAt: iso(-1.2 * H), config: { minPoints: 80 } },
    { ...base, id: 3, kind: "reddit", name: "r/LocalLLaMA", url: "https://www.reddit.com/r/LocalLLaMA/top.json?t=day", weight: 1.1, enabled: true, lastFetchedAt: iso(-1.2 * H) },
    { ...base, id: 4, kind: "reddit", name: "r/selfhosted", url: "https://www.reddit.com/r/selfhosted/top.json?t=day", weight: 0.8, enabled: true, lastFetchedAt: iso(-1.2 * H) },
    { ...base, id: 5, kind: "rss", name: "Flowkit blog", url: "https://blog.flowkit.example/rss/", weight: 1, enabled: true, lastFetchedAt: iso(-1.2 * H) },
    { ...base, id: 6, kind: "rss", name: "Model lab news", url: "https://model-lab.example.com/news/rss.xml", weight: 1.2, enabled: true, lastFetchedAt: iso(-7.2 * H), consecutiveFailures: 3, lastError: "HTTP 404 Not Found (feed moved?)" },
    { ...base, id: 7, kind: "newsapi", name: "NewsAPI: AI infrastructure", url: "https://newsapi.org/v2/everything?q=AI+infrastructure", weight: 0.7, enabled: true, lastFetchedAt: iso(-1.2 * H) },
    { ...base, id: 8, kind: "email", name: "Newsletters label (Gmail)", url: "imap://label/AI-newsletters", weight: 0.9, enabled: false, lastFetchedAt: null },
    { ...base, id: 9, kind: "github", name: "My GitHub activity", url: "https://github.com/example-user", weight: 0.6, enabled: true, lastFetchedAt: iso(-1.2 * H) },
  ];
}

type StorySeed = { id: number; title: string; summary: string; score: number | null; reason: string | null; angle: string | null; status: Story["status"]; tags: string[]; ago: number; items: [number, string, string][] };

const STORY_SEEDS: StorySeed[] = [
  {
    id: 101,
    title: "Claude Agent SDK adds persistent memory and scoped tool permissions",
    summary: "The SDK now keeps memory between sessions and lets each tool declare what it may touch, so agents can run longer jobs without a human re-checking every step.",
    score: 92,
    reason: "Direct hit on agents and tool use. You run Atlas with restricted tools, so you can compare their model to yours.",
    angle: "How scoped tool permissions compare with the restricted-tool setup in Atlas, with one concrete config.",
    status: "shortlisted",
    tags: ["agents", "Claude", "MCP"],
    ago: -5 * H,
    items: [
      [1, "Notes on the new Agent SDK memory API", "https://ai-notes.example.com/2026/Dec/15/agent-sdk-memory/"],
      [2, "Agent SDK: persistent memory and scoped permissions (412 points)", "https://news.ycombinator.com/item?id=90000001"],
      [3, "First impressions: SDK memory with local tools", "https://www.reddit.com/r/LocalLLaMA/comments/abc101/"],
      [6, "Introducing memory for agents", "https://model-lab.example.com/news/agent-memory"],
      [7, "AI firms race to make agents remember", "https://example-news.com/ai-agents-memory"],
    ],
  },
  {
    id: 102,
    title: "Ollama ships parallel model serving and a smarter GPU scheduler",
    summary: "Several models can now stay loaded and answer at once, with the scheduler sharing VRAM between them instead of swapping.",
    score: 86,
    reason: "Self-hosted AI on a single box is a core topic, and your homelab runs Ollama for embeddings and scoring.",
    angle: "Before and after numbers from my home server: how many agents can share one GPU now.",
    status: "shortlisted",
    tags: ["Ollama", "local LLM", "homelab"],
    ago: -9 * H,
    items: [
      [3, "Ollama parallel serving is finally here", "https://www.reddit.com/r/LocalLLaMA/comments/abc102/"],
      [2, "Ollama 0.9 release notes (288 points)", "https://news.ycombinator.com/item?id=90000002"],
      [4, "Running 4 models at once on a 3090", "https://www.reddit.com/r/selfhosted/comments/abc103/"],
    ],
  },
  {
    id: 103,
    title: "Flowkit adds native agent nodes with MCP tool calling",
    summary: "Workflows can now call MCP servers as tools from an agent node, with retries and per-tool credentials.",
    score: 79,
    reason: "Workflow automation and MCP are both on your topic list, and three sources cover it today.",
    angle: "What native agent nodes change for workflow tools, and when plain code is still simpler.",
    status: "shortlisted",
    tags: ["flowkit", "MCP", "automation"],
    ago: -14 * H,
    items: [
      [5, "Agent nodes now speak MCP", "https://blog.flowkit.example/agent-nodes-mcp/"],
      [2, "Flowkit agent nodes with MCP (156 points)", "https://news.ycombinator.com/item?id=90000003"],
    ],
  },
  {
    id: 104,
    title: "Open-weights 32B coding model tops agent benchmarks on a single 24 GB GPU",
    summary: "A new open-weights model scores near closed models on multi-step agent tasks and fits a 24 GB card at 4-bit.",
    score: 88,
    reason: "Local models running agent teams: exactly what you write about.",
    angle: "I ran my four-agent team on it for a week. What held up and what did not.",
    status: "drafted",
    tags: ["open weights", "agents", "local LLM"],
    ago: -1.2 * D,
    items: [
      [3, "32B coder beats bigger models on agent evals", "https://www.reddit.com/r/LocalLLaMA/comments/abc104/"],
      [1, "Trying the new 32B coder with tool calls", "https://ai-notes.example.com/2026/Dec/14/32b-coder/"],
      [2, "Open 32B model for agents (530 points)", "https://news.ycombinator.com/item?id=90000004"],
      [4, "Fits on one 24 GB card at Q4", "https://www.reddit.com/r/selfhosted/comments/abc105/"],
    ],
  },
  {
    id: 105,
    title: "Cloud GPU prices for inference drop by a third in a year",
    summary: "A new price survey finds rented inference GPUs cost about a third less than a year ago, with spot capacity cheaper still.",
    score: 71,
    reason: "Self-hosted AI is on your list, and cheaper cloud GPUs change the case for running models at home.",
    angle: "When a home server still beats rented GPUs, with my own monthly numbers.",
    status: "new",
    tags: ["infrastructure", "pricing"],
    ago: -20 * H,
    items: [[7, "Inference GPU prices fall a third in a year", "https://example-news.com/gpu-inference-prices"]],
  },
  {
    id: 106,
    title: "Docker adds a built-in model runner to Compose",
    summary: "Compose files can now declare a model service that pulls and serves a local model next to the app.",
    score: 66,
    reason: "Homelab and self-hosting, practical for anyone running stacks at home.",
    angle: "A one-file Compose stack for a private chat app on a home server.",
    status: "new",
    tags: ["Docker", "homelab", "local LLM"],
    ago: -26 * H,
    items: [
      [2, "Compose model runner (201 points)", "https://news.ycombinator.com/item?id=90000006"],
      [4, "Docker model runner in Compose is neat", "https://www.reddit.com/r/selfhosted/comments/abc106/"],
    ],
  },
  {
    id: 107,
    title: "Tailscale app connectors now work for homelab services",
    summary: "Expose a single service to a tailnet without opening ports, with per-app access rules.",
    score: 58,
    reason: "Homelab networking. Useful, but smaller news.",
    angle: null,
    status: "new",
    tags: ["Tailscale", "homelab"],
    ago: -30 * H,
    items: [[4, "App connectors for homelabs", "https://www.reddit.com/r/selfhosted/comments/abc107/"]],
  },
  {
    id: 108,
    title: "Prompt caching cuts agent costs by half in a public benchmark",
    summary: "A benchmark of long-running agents shows caching system prompts and tool definitions halves token spend.",
    score: null,
    reason: null,
    angle: null,
    status: "new",
    tags: [],
    ago: -40 * 60_000,
    items: [[1, "Caching for agent loops, measured", "https://ai-notes.example.com/2026/Dec/15/caching-agents/"]],
  },
  {
    id: 109,
    title: "Celebrity launches AI companion app",
    summary: "A celebrity-backed AI companion app tops the charts.",
    score: 9,
    reason: "Celebrity and lifestyle: on your avoid list.",
    angle: null,
    status: "skipped",
    tags: ["consumer"],
    ago: -2 * D,
    items: [[7, "Star-backed AI app goes viral", "https://example-news.com/celebrity-ai-app"]],
  },
  {
    id: 110,
    title: "Self-hosted RAG on a home server: a practical stack",
    summary: "A write-up of a private retrieval setup with Postgres, pgvector and a local embedding model.",
    score: 74,
    reason: "Practical how-to on self-hosted AI, close to your own setup.",
    angle: null,
    status: "published",
    tags: ["RAG", "homelab", "how to"],
    ago: -4 * D,
    items: [[4, "My self-hosted RAG stack", "https://www.reddit.com/r/selfhosted/comments/abc110/"]],
  },
];

export function sampleStories(): { stories: Story[]; items: Item[] } {
  const stories: Story[] = [];
  const items: Item[] = [];
  let itemId = 1000;
  for (const s of STORY_SEEDS) {
    stories.push({
      id: s.id,
      title: s.title,
      summary: s.summary,
      score: s.score,
      scoreReason: s.reason,
      angle: s.angle,
      status: s.status,
      topicTags: s.tags,
      sourceCount: s.items.length,
      firstSeenAt: iso(s.ago),
      scoredAt: s.score === null ? null : iso(s.ago + 20 * 60_000),
      pickedAt: s.status === "drafted" || s.status === "published" ? iso(s.ago + 3 * H) : null,
    });
    s.items.forEach(([sourceId, title, url], i) => {
      items.push({
        id: itemId++,
        sourceId,
        url,
        canonicalUrl: url,
        title,
        summary: i === 0 ? s.summary : "",
        author: null,
        publishedAt: iso(s.ago - i * 40 * 60_000),
        sourceScore: sourceId === 2 || sourceId === 3 || sourceId === 4 ? 120 + i * 57 : null,
        storyId: s.id,
        createdAt: iso(s.ago),
      });
    });
  }
  return { stories, items };
}

// ---------- images (SVG data URIs standing in for rendered PNGs) ----------

function svgUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const BG_THEMES = [
  { a: "#7CF2C2", b: "#1d3b33", shape: "rings" },
  { a: "#8fb8ff", b: "#1c2740", shape: "grid" },
  { a: "#f2c97c", b: "#3b2f1d", shape: "orb" },
] as const;

function backgroundSvg(w: number, h: number, theme: number): string {
  const t = BG_THEMES[theme % BG_THEMES.length]!;
  const cx = w * 0.62;
  const cy = h * 0.48;
  const r = Math.min(w, h) * 0.32;
  let art = "";
  if (t.shape === "rings") {
    for (let i = 0; i < 7; i++) art += `<circle cx="${cx}" cy="${cy}" r="${r * (0.35 + i * 0.16)}" fill="none" stroke="${t.a}" stroke-opacity="${0.5 - i * 0.06}" stroke-width="${Math.max(1, w / 600)}"/>`;
    art += `<circle cx="${cx}" cy="${cy}" r="${r * 0.22}" fill="${t.a}" fill-opacity="0.85"/>`;
  } else if (t.shape === "grid") {
    const step = w / 16;
    for (let x = 0; x <= w; x += step) art += `<line x1="${x}" y1="0" x2="${x - w * 0.2}" y2="${h}" stroke="${t.a}" stroke-opacity="0.12"/>`;
    for (let i = 0; i < 9; i++) art += `<rect x="${cx - r + (i % 3) * r * 0.7}" y="${cy - r + Math.floor(i / 3) * r * 0.7}" width="${r * 0.55}" height="${r * 0.55}" rx="${r * 0.08}" fill="${t.a}" fill-opacity="${0.15 + (i % 4) * 0.15}"/>`;
  } else {
    art += `<circle cx="${cx}" cy="${cy}" r="${r * 1.1}" fill="url(#glow)"/><circle cx="${cx}" cy="${cy}" r="${r * 0.45}" fill="${t.a}" fill-opacity="0.9"/>`;
  }
  return `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0E0F12"/><stop offset="1" stop-color="${t.b}"/></linearGradient><radialGradient id="glow"><stop offset="0" stop-color="${t.a}" stop-opacity="0.5"/><stop offset="1" stop-color="${t.a}" stop-opacity="0"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#bg)"/>${art}`;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function wrap(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > maxChars) {
      if (cur) lines.push(cur);
      cur = w;
    } else cur = (cur + " " + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 5);
}

export function renderAssetSvg(w: number, h: number, theme: number, title?: string, kicker?: string, slide?: { heading: string; body: string; index: number; total: number }): string {
  let text = "";
  const pad = w * 0.07;
  if (slide) {
    const fs = w * 0.07;
    const lines = wrap(slide.heading, 18);
    text += lines.map((l, i) => `<text x="${pad}" y="${h * 0.3 + i * fs * 1.15}" font-family="Inter, sans-serif" font-size="${fs}" font-weight="700" fill="#F4F1EA">${escapeXml(l)}</text>`).join("");
    const body = wrap(slide.body, 34);
    text += body.map((l, i) => `<text x="${pad}" y="${h * 0.3 + lines.length * fs * 1.15 + w * 0.06 + i * w * 0.055}" font-family="Inter, sans-serif" font-size="${w * 0.04}" fill="#C9C6BF">${escapeXml(l)}</text>`).join("");
    text += `<text x="${pad}" y="${h - pad}" font-family="Inter, sans-serif" font-size="${w * 0.03}" fill="#7CF2C2">${slide.index} / ${slide.total}</text>`;
  } else if (title) {
    const portrait = h > w;
    const fs = portrait ? w * 0.075 : h * 0.085;
    const lines = wrap(title, portrait ? 18 : 30);
    const y0 = portrait ? h * 0.55 : h * 0.42;
    if (kicker) text += `<text x="${pad}" y="${y0 - fs * 1.1}" font-family="Inter, sans-serif" font-size="${fs * 0.42}" font-weight="600" letter-spacing="2" fill="#7CF2C2">${escapeXml(kicker.toUpperCase())}</text>`;
    text += lines.map((l, i) => `<text x="${pad}" y="${y0 + i * fs * 1.15}" font-family="Inter, sans-serif" font-size="${fs}" font-weight="700" fill="#F4F1EA">${escapeXml(l)}</text>`).join("");
    text += `<text x="${pad}" y="${h - pad * 0.7}" font-family="Inter, sans-serif" font-size="${fs * 0.38}" fill="#8A8F98">example.com</text>`;
  }
  const shade = title || slide ? `<rect width="${w}" height="${h}" fill="#0E0F12" fill-opacity="0.45"/>` : "";
  return svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${backgroundSvg(w, h, theme)}${shade}${text}</svg>`);
}

const SIZES: Record<Exclude<AssetKind, "carousel">, [number, number]> = {
  background_wide: [1792, 1024],
  background_tall: [1024, 1280],
  banner: [1920, 1080],
  og: [1200, 630],
  linkedin: [1200, 627],
  x: [1600, 900],
  portrait: [1080, 1350],
};

let assetSeq = 5000;
export function makeAssets(postId: number, title: string, carousel: { heading: string; body: string }[], selectedTheme = 0, prompt = "Abstract layered rings over a dark field, one mint light source"): Asset[] {
  const out: Asset[] = [];
  const base = (kind: AssetKind, w: number, h: number, path: string, position = 0, selected = true): Asset => ({
    id: assetSeq++,
    postId,
    kind,
    position,
    path,
    mime: "image/png",
    width: w,
    height: h,
    sha256: Math.random().toString(16).slice(2).padEnd(16, "0"),
    prompt: kind.startsWith("background") ? prompt : null,
    provider: kind.startsWith("background") ? "gemini:gemini-nano-banana-3" : "template",
    publicUrl: null,
    selected,
    createdAt: iso(-2 * H),
  });
  for (let t = 0; t < 3; t++) {
    const [w, h] = SIZES.background_wide;
    out.push(base("background_wide", w, h, renderAssetSvg(w / 4, h / 4, t), t, t === selectedTheme));
  }
  for (let t = 0; t < 3; t++) {
    const [w, h] = SIZES.background_tall;
    out.push(base("background_tall", w, h, renderAssetSvg(w / 4, h / 4, t), t, t === selectedTheme));
  }
  for (const k of ["banner", "og", "linkedin", "x", "portrait"] as const) {
    const [w, h] = SIZES[k];
    out.push(base(k, w, h, renderAssetSvg(w / 3, h / 3, selectedTheme, title, "Local AI")));
  }
  carousel.forEach((s, i) => {
    out.push(base("carousel", 1080, 1350, renderAssetSvg(360, 450, selectedTheme, undefined, undefined, { ...s, index: i + 1, total: carousel.length }), i));
  });
  return out;
}

// ---------- posts ----------

const ARTICLE_42 = `I spent last week running Atlas, my orchestrator agent, and its four specialist agents on one open-weights model instead of a paid API. Everything ran on my home server, on a single 24 GB card.

Short version: it held up better than I expected for routine work, and it broke in exactly two places.

## The setup

- **Model:** the new 32B open-weights coder, 4-bit quantised, served by Ollama with parallel serving on.
- **Hardware:** one RTX 3090 (24 GB), 64 GB RAM, nothing else on the GPU.
- **Agents:** the same five agents I use every day, each with a short list of allowed tools.
- **Workload:** my real week. Inbox triage, research briefs, small code fixes, and a daily research digest.

## What held up

Tool calling was the surprise. Across 1,140 tool calls the model picked the right tool with valid arguments 96% of the time. The restricted tool lists matter here: an agent that can only see four tools has far fewer ways to be wrong.

Latency was fine for anything that runs in the background. The daily digest took 41 seconds end to end, against 18 seconds on the hosted model I normally use. Nobody waits for a digest that runs before breakfast.

## Where it broke

1. **Long plans.** When the orchestrator had to plan more than six steps, it started to repeat steps or forget the goal. Splitting the plan into two halves fixed most of it.
2. **Context pressure.** With three agents active, the shared VRAM forced shorter contexts. Research briefs with many sources lost detail.

## What I changed

I kept the open model for the specialist agents and moved only the orchestrator back to a hosted model. That cut my API spend for the week by about 70%, and the quality of the daily work did not drop in any way I could notice.

## The takeaway

If your agents have narrow jobs and narrow tool lists, a local 32B model can do most of the work today. Keep the planner on the strongest model you can afford, and give everything else to the box under your desk.
`;

export function samplePosts(): { posts: Post[]; variants: Variant[]; research: Research[]; publications: Publication[]; assets: Asset[] } {
  const posts: Post[] = [];
  const variants: Variant[] = [];
  const research: Research[] = [];
  const publications: Publication[] = [];
  const assets: Asset[] = [];
  let vid = 300;
  let pid = 700;

  const mkVariant = (postId: number, platform: Variant["platform"], body: string, extras: Variant["extras"] = {}, enabled = true): Variant => {
    const v: Variant = { id: vid++, postId, platform, body, extras, enabled, version: 1, updatedAt: iso(-2 * H) };
    variants.push(v);
    return v;
  };
  const mkPub = (v: Variant, status: Publication["status"], runAt: number, extra: Partial<Publication> = {}) => {
    const published = status === "published";
    publications.push({
      id: pid++,
      variantId: v.id,
      postId: v.postId,
      platform: v.platform,
      idempotencyKey: `${v.postId}:${v.platform}`,
      contentHash: "c0ffee" + v.id,
      status,
      runAt: iso(runAt),
      externalId: published ? `dry-${v.id}` : null,
      url: published ? `https://example.invalid/dry-run/${v.platform}/${v.postId}` : null,
      error: null,
      dryRun: true,
      attempts: status === "pending" ? 0 : 1,
      publishedAt: published ? iso(runAt + 40_000) : null,
      createdAt: iso(runAt - 3 * H),
      ...extra,
    });
  };

  // #42: in review, full set of variants.
  const carousel42 = [
    { heading: "5 agents, 1 GPU", body: "A week of my real workload on a local 32B model." },
    { heading: "The setup", body: "RTX 3090, 4-bit quant, Ollama parallel serving, restricted tool lists." },
    { heading: "What held up", body: "96% correct tool calls across 1,140 calls." },
    { heading: "Where it broke", body: "Plans longer than six steps, and context under VRAM pressure." },
    { heading: "What I changed", body: "Planner on a hosted model, specialists local. About 70% lower spend." },
    { heading: "Full write-up", body: "Link in bio: example.com" },
  ];
  posts.push({
    id: 42,
    storyId: 104,
    kind: "article",
    seed: null,
    angle: "I ran my four-agent team on it for a week. What held up and what did not.",
    title: "I ran a four-agent team on one 24 GB GPU for a week",
    slug: "four-agent-team-one-24gb-gpu",
    bodyMd: ARTICLE_42,
    seoDescription: "A week of running a real four-agent workload on a local 32B open-weights model: what held up, where it broke, and the split that cut API spend by 70%.",
    tags: ["agents", "local llm", "homelab"],
    status: "in_review",
    quality: {
      overall: 86,
      checks: [
        { name: "Facts supported by sources", score: 90, notes: ["The 96% figure comes from your own logs; say so in the text."] },
        { name: "Voice and tone", score: 88, notes: [] },
        { name: "Hook strength", score: 78, notes: ["The opening line could name the result sooner."] },
        { name: "Length", score: 92, notes: [] },
        { name: "Banned phrases and dashes", score: 100, notes: [] },
      ],
      hardFailures: [],
    },
    version: 3,
    error: null,
    createdAt: iso(-20 * H),
    updatedAt: iso(-2 * H),
  });
  mkVariant(42, "blog", ARTICLE_42);
  mkVariant(
    42,
    "linkedin",
    `I ran my whole agent team on one 24 GB GPU for a week.\n\nFive agents, one open-weights 32B model, my real workload. No paid API.\n\nWhat held up:\n96% of 1,140 tool calls were correct. Narrow tool lists do most of the work here.\n\nWhere it broke:\nPlans longer than six steps, and research briefs when three agents shared the VRAM.\n\nWhat I changed:\nThe planner went back to a hosted model. The specialists stayed local. API spend for the week dropped about 70%.\n\nIf your agents have narrow jobs, try a local model for them this week. Keep the planner strong.\n\n#AIagents #LocalLLM #Homelab`,
    { firstComment: "Full write-up with the setup and numbers: https://example.com/articles/four-agent-team-one-24gb-gpu", hashtags: ["AIagents", "LocalLLM", "Homelab"] },
  );
  mkVariant(42, "x", "I ran my four-agent team on one 24 GB GPU for a week. 96% of tool calls were correct. It broke on long plans. 🧵", {
    thread: [
      "I ran my four-agent team on one 24 GB GPU for a week. 96% of tool calls were correct. It broke on long plans. 🧵",
      "Setup: RTX 3090, a 32B open-weights coder at 4-bit, Ollama with parallel serving, and the same restricted tool lists I use every day.",
      "Where it broke: plans longer than six steps, and research briefs when three agents shared VRAM.",
      "Fix: planner back on a hosted model, specialists local. About 70% less API spend for the week.\n\nFull write-up: https://example.com/articles/four-agent-team-one-24gb-gpu",
    ],
  });
  mkVariant(
    42,
    "threads",
    "Ran my four-agent team on one 24 GB GPU for a week. Local 32B model, real workload.\n\nTool calls: 96% correct. Long plans: not great. The handover between agents felt seamless once the planner moved back to a hosted model.\n\nSpend dropped about 70%. Full notes: example.com/articles/four-agent-team-one-24gb-gpu",
  );
  mkVariant(
    42,
    "instagram",
    "Five agents. One 24 GB GPU. A full week of my real work.\n\nI moved my agent team onto a local open-weights model to see what breaks. Tool calls held up (96% correct). Long plans did not.\n\nThe fix was simple: keep the planner on the strongest model, run the specialists locally. About 70% less API spend.\n\nFull write-up: link in bio.\n\n#aiagents #localllm #homelab #selfhosted #automation",
    { carousel: carousel42, hashtags: ["aiagents", "localllm", "homelab", "selfhosted", "automation"] },
  );
  assets.push(...makeAssets(42, "I ran a four-agent team on one 24 GB GPU for a week", carousel42));
  research.push({
    id: 900,
    storyId: 104,
    postId: 42,
    brief: "Find the model's benchmark results, memory needs at 4-bit, and independent reports of agent use.",
    notes: "Independent reports agree on tool-calling quality. Fewer reports on long multi-step planning; your own logs are the main source for that claim.",
    facts: [
      { claim: "The 32B model fits on a 24 GB GPU at 4-bit quantisation.", sourceUrl: "https://www.reddit.com/r/selfhosted/comments/abc105/", quote: "Runs fine at Q4 on a single 3090 with 8k context." },
      { claim: "It scores close to leading closed models on multi-step agent benchmarks.", sourceUrl: "https://news.ycombinator.com/item?id=90000004" },
      { claim: "Ollama parallel serving keeps several models loaded and shares VRAM.", sourceUrl: "https://www.reddit.com/r/LocalLLaMA/comments/abc102/", quote: "No more swapping between my embedder and chat model." },
      { claim: "Tool-call accuracy improves when the tool list is short.", sourceUrl: "https://ai-notes.example.com/2026/Dec/14/32b-coder/" },
    ],
    sources: [
      { url: "https://ai-notes.example.com/2026/Dec/14/32b-coder/", title: "Trying the new 32B coder with tool calls" },
      { url: "https://news.ycombinator.com/item?id=90000004", title: "Open 32B model for agents" },
      { url: "https://www.reddit.com/r/selfhosted/comments/abc105/", title: "Fits on one 24 GB card at Q4" },
    ],
    createdAt: iso(-19 * H),
  });

  // #43: drafting from a manual seed.
  posts.push({
    id: 43,
    storyId: null,
    kind: "article",
    seed: "How I back up my homelab Postgres with pg_dump and a 14-day rotation",
    angle: null,
    title: "",
    slug: "",
    bodyMd: "",
    seoDescription: "",
    tags: [],
    status: "drafting",
    quality: null,
    version: 1,
    error: null,
    createdAt: iso(-25 * 60_000),
    updatedAt: iso(-25 * 60_000),
  });

  // #44: stopped when the daily AI budget ran out.
  posts.push({
    id: 44,
    storyId: null,
    kind: "article",
    seed: "What Tailscale serve changes for a home server",
    angle: null,
    title: "",
    slug: "",
    bodyMd: "",
    seoDescription: "",
    tags: [],
    status: "failed",
    quality: null,
    version: 1,
    error: "research: The daily AI budget ran out. Raise it in Settings, or wait for it to reset, then press Try again.",
    createdAt: iso(-40 * 60_000),
    updatedAt: iso(-38 * 60_000),
  });

  // #41: approved and scheduled for tomorrow.
  const p41 = {
    id: 41,
    title: "A one-file Compose stack for a private chat app",
    slug: "one-file-compose-private-chat",
    seo: "Docker Compose can now run a local model next to your app. Here is the one-file stack I use on my home server for a private chat app.",
  };
  posts.push({
    id: p41.id,
    storyId: 106,
    kind: "article",
    seed: null,
    angle: null,
    title: p41.title,
    slug: p41.slug,
    bodyMd: "Docker Compose can now declare a model service.\n\n## The stack\n\nOne file, three services.\n",
    seoDescription: p41.seo,
    tags: ["docker", "homelab"],
    status: "scheduled",
    quality: { overall: 82, checks: [], hardFailures: [] },
    version: 2,
    error: null,
    createdAt: iso(-1.5 * D),
    updatedAt: iso(-1 * D),
  });
  const v41 = [
    mkVariant(41, "blog", "Docker Compose can now declare a model service."),
    mkVariant(41, "linkedin", "Docker Compose can now run a local model next to your app. Here is my one-file stack."),
    mkVariant(41, "x", "Compose can now run a local model as a service. My one-file private chat stack:"),
    mkVariant(41, "threads", "Compose runs local models now. My one-file stack for a private chat app."),
    mkVariant(41, "instagram", "One file. A private chat app on my homelab.", {}, false),
  ];
  mkPub(v41[0]!, "pending", 0.8 * D);
  mkPub(v41[1]!, "pending", 0.82 * D);
  mkPub(v41[2]!, "pending", 0.85 * D);
  mkPub(v41[3]!, "pending", 0.95 * D);

  // #40: published two days ago, all good.
  posts.push({
    id: 40,
    storyId: 110,
    kind: "article",
    seed: null,
    angle: null,
    title: "Self-hosted RAG on a home server, the stack I actually use",
    slug: "self-hosted-rag-home-server",
    bodyMd: "Postgres, pgvector and a local embedder.\n",
    seoDescription: "Postgres with pgvector, a local embedding model and a tiny API: a private retrieval setup at home.",
    tags: ["rag", "homelab"],
    status: "published",
    quality: { overall: 88, checks: [], hardFailures: [] },
    version: 2,
    error: null,
    createdAt: iso(-3 * D),
    updatedAt: iso(-2 * D),
  });
  const v40 = [
    mkVariant(40, "blog", "Postgres, pgvector and a local embedder."),
    mkVariant(40, "linkedin", "My self-hosted RAG stack, explained."),
    mkVariant(40, "x", "Self-hosted RAG on a home server:"),
    mkVariant(40, "threads", "My private RAG stack."),
    mkVariant(40, "instagram", "Private RAG on a homelab."),
  ];
  v40.forEach((v, i) => mkPub(v, "published", -2 * D + i * 30 * 60_000));

  // #39: partly published: X failed, Threads unknown.
  posts.push({
    id: 39,
    storyId: null,
    kind: "article",
    seed: "Workflow tools versus a small purpose-built app",
    angle: null,
    title: "When a workflow tool is enough, and when to write a small app",
    slug: "workflow-tool-or-small-app",
    bodyMd: "Workflow tools get you far.\n",
    seoDescription: "A plain comparison of visual workflow tools and small purpose-built apps: where each one wins and how to tell which you need.",
    tags: ["workflows", "automation"],
    status: "partially_published",
    quality: { overall: 84, checks: [], hardFailures: [] },
    version: 1,
    error: null,
    createdAt: iso(-6 * D),
    updatedAt: iso(-5 * D),
  });
  const v39 = [
    mkVariant(39, "blog", "Workflow tools get you far."),
    mkVariant(39, "linkedin", "Workflow tool or a small app? A simple way to decide."),
    mkVariant(39, "x", "Workflow tool or small app? How to decide. Thread:"),
    mkVariant(39, "threads", "Workflow tools versus small apps, in plain terms."),
  ];
  mkPub(v39[0]!, "published", -5 * D);
  mkPub(v39[1]!, "published", -5 * D + 30 * 60_000);
  mkPub(v39[2]!, "failed", -5 * D + 60 * 60_000, { error: "X API: 403 Forbidden (write limit reached for this month)" });
  mkPub(v39[3]!, "unknown", -5 * D + 3 * H, { error: "Timed out waiting for the Threads publish call. It may or may not have posted." });

  // older published posts for the analytics history
  const older = [
    { id: 38, title: "MCP servers I actually keep running", days: 8 },
    { id: 37, title: "A research agent that reads my feeds, a month in", days: 11 },
    { id: 36, title: "A small model bake-off: three models, the same jobs", days: 15 },
    { id: 35, title: "What a four-agent team costs per month", days: 19 },
  ];
  for (const o of older) {
    posts.push({
      id: o.id,
      storyId: null,
      kind: "article",
      seed: null,
      angle: null,
      title: o.title,
      slug: o.title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      bodyMd: "",
      seoDescription: "",
      tags: [],
      status: "published",
      quality: null,
      version: 1,
      error: null,
      createdAt: iso(-(o.days + 1) * D),
      updatedAt: iso(-o.days * D),
    });
    const vs = [mkVariant(o.id, "blog", ""), mkVariant(o.id, "linkedin", ""), mkVariant(o.id, "x", "")];
    vs.forEach((v, i) => mkPub(v, "published", -o.days * D + i * 40 * 60_000));
  }

  return { posts, variants, research, publications, assets };
}

export function sampleMetrics(pubs: Publication[]): Record<number, { impressions: number; likes: number; comments: number; reposts: number; clicks: number }> {
  const out: Record<number, { impressions: number; likes: number; comments: number; reposts: number; clicks: number }> = {};
  for (const p of pubs) {
    if (p.status !== "published") continue;
    const seed = (p.id * 7919) % 97;
    const base = p.platform === "linkedin" ? 2400 : p.platform === "x" ? 1300 : p.platform === "blog" ? 600 : p.platform === "instagram" ? 900 : 500;
    const impressions = Math.round(base * (0.6 + seed / 80));
    out[p.id] = {
      impressions,
      likes: Math.round(impressions * 0.031),
      comments: Math.round(impressions * 0.004),
      reposts: Math.round(impressions * 0.003),
      clicks: Math.round(impressions * (p.platform === "blog" ? 0 : 0.012)),
    };
  }
  return out;
}

export function sampleNewsletters(): Newsletter[] {
  return [
    {
      id: 12,
      weekStart: new Date(now() - 4 * D).toISOString().slice(0, 10),
      subject: "The Weekly Digest #12: four agents on one GPU",
      preheader: "A week of local agents, a one-file Compose stack, and three links worth your time.",
      bodyMd: `Hi,\n\nThis week I moved my whole agent team onto one local GPU to see what breaks.\n\n## I ran a four-agent team on one 24 GB GPU for a week\n\n96% of tool calls were right. Here are the two places it broke and what I changed.\n\n[Read the write-up](https://example.com/articles/four-agent-team-one-24gb-gpu)\n\n## Self-hosted RAG on a home server\n\nThe stack I actually use, and the parts I would skip next time.\n\n[Read it](https://example.com/articles/self-hosted-rag-home-server)\n\n## Worth your time\n\n- [Parallel model serving](https://example.com/parallel-serving) Several models loaded at once, sharing VRAM.\n- [Agent nodes that call MCP servers](https://example.com/agent-nodes) Tools without glue code.\n- [Prompt caching on long loops](https://example.com/prompt-caching) Roughly halves token spend.\n\n## Build notes\n\nGive each of your agents a list of four tools or fewer. It is the cheapest accuracy win I know.`,
      status: "draft",
      contentHash: null,
      externalId: null,
      error: null,
      approvedAt: null,
      sentAt: null,
      createdAt: iso(-3 * H),
      listIds: null,
      sendAt: null,
    },
    {
      id: 11,
      weekStart: new Date(now() - 11 * D).toISOString().slice(0, 10),
      subject: "The Weekly Digest #11: a small model bake-off",
      preheader: "Three small models on the same jobs, and what my agent team costs per month.",
      bodyMd: "Hi,\n\nThis week: three small models on the same jobs, and the real monthly cost of my agents.\n\nAlex",
      status: "sent",
      contentHash: "abc",
      externalId: "campaign-88",
      error: null,
      approvedAt: iso(-7.2 * D),
      sentAt: iso(-7 * D),
      createdAt: iso(-7.4 * D),
      listIds: [3],
      sendAt: null,
    },
  ];
}

export function sampleAccounts(): PublicAccount[] {
  const mk = (kind: PublicAccount["kind"], status: PublicAccount["status"], extra: Partial<PublicAccount> = {}): PublicAccount => ({
    kind,
    displayName: "",
    connected: status !== "unset",
    meta: {},
    expiresAt: null,
    status,
    lastCheckedAt: status === "unset" ? null : iso(-5 * H),
    lastError: null,
    ...extra,
  });
  return [
    mk("anthropic", "ok", { displayName: "Anthropic API" }),
    mk("openai", "ok", { displayName: "OpenAI API" }),
    mk("gemini", "unset"),
    mk("perplexity", "unset"),
    mk("newsapi", "ok"),
    mk("github", "ok", { displayName: "example-user" }),
    mk("linkedin", "expiring", { displayName: "Alex Rivera", expiresAt: iso(5 * D), meta: { personUrn: "urn:li:person:demo123" } }),
    mk("x", "ok", { displayName: "@alexrivera", expiresAt: iso(1.4 * H), renews: true, meta: { username: "alexrivera", connectedVia: "oauth" } }),
    mk("threads", "ok", { displayName: "@alex.builds", expiresAt: iso(41 * D), meta: { userId: "1789000000" } }),
    mk("instagram", "error", { displayName: "@alex.builds", lastError: "Token was revoked. Paste a new long-lived token.", meta: { igUserId: "1784000000" } }),
    mk("listmonk", "ok", { meta: { url: "https://lists.example.com", username: "postroom" } }),
    mk("reddit", "unset"),
    mk("imap", "unset"),
    mk("search_console", "ok", { displayName: "postroom@example-site.iam.gserviceaccount.com", meta: { siteUrl: "sc-domain:example.com" } }),
    mk("cloudflare", "ok", { meta: { zoneId: "3f2a9c1d7e4b5a6c8d9e0f1a2b3c4d5e" } }),
    mk("vercel", "ok", { meta: { teamId: "team_demo" } }),
  ];
}

export function sampleEvents(): EventRow[] {
  const rows: [number, EventRow["actor"], string, string | null, number | null, EventRow["level"], unknown][] = [
    [-3 * 60_000, "system", "ingest.done", null, null, "info", { sources: 8, newItems: 23 }],
    [-25 * 60_000, "web", "post.created", "post", 43, "info", { seed: "homelab Postgres backups" }],
    [-40 * 60_000, "system", "score.done", null, null, "info", { scored: 11 }],
    [-2 * H, "system", "review.sent", "post", 42, "info", { telegramMessages: 5 }],
    [-2.1 * H, "system", "images.generated", "post", 42, "info", { backgrounds: 3, renders: 11 }],
    [-3 * H, "system", "draft.done", "post", 42, "info", { quality: 86 }],
    [-4 * H, "system", "research.done", "post", 42, "info", { facts: 4 }],
    [-5 * H, "telegram", "story.picked", "story", 104, "info", null],
    [-7.2 * H, "system", "source.failed", "source", 6, "warn", { error: "HTTP 404 Not Found", consecutiveFailures: 3 }],
    [-9 * H, "system", "account.expiring", "account", null, "warn", { kind: "linkedin", days: 5 }],
    [-1 * D, "web", "post.approved", "post", 41, "info", { platforms: ["blog", "linkedin", "x", "threads"] }],
    [-2 * D, "system", "publish.done", "post", 40, "info", { platform: "linkedin", dryRun: true }],
    [-5 * D, "system", "publish.failed", "post", 39, "error", { platform: "x", error: "403 Forbidden" }],
    [-5 * D, "system", "publish.unknown", "post", 39, "warn", { platform: "threads", error: "timeout" }],
    [-6 * D, "system", "budget.near", null, null, "warn", { day: 2.71, dailyBudget: 3 }],
  ];
  return rows.map(([ago, actor, type, entity, entityId, level, data], i) => ({ id: 2000 - i, at: iso(ago), actor, type, entity, entityId, data, level }));
}

export function sampleUsage(days: number) {
  const byDay: { day: string; costUsd: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now() - i * D).toISOString().slice(0, 10);
    const wk = new Date(now() - i * D).getUTCDay();
    const base = wk === 0 || wk === 6 ? 0.35 : 1.4;
    byDay.push({ day: d, costUsd: Math.round((base + ((i * 37) % 11) / 10) * 100) / 100 });
  }
  const total = byDay.reduce((s, d) => s + d.costUsd, 0);
  const byPurpose = [
    { purpose: "draft", share: 0.38, calls: 96 },
    { purpose: "research", share: 0.21, calls: 64 },
    { purpose: "critic", share: 0.12, calls: 48 },
    { purpose: "variants", share: 0.11, calls: 120 },
    { purpose: "images", share: 0.1, calls: 36 },
    { purpose: "score", share: 0.06, calls: 610 },
    { purpose: "embeddings", share: 0.02, calls: 1400 },
  ].map((p) => ({ purpose: p.purpose, costUsd: Math.round(total * p.share * 100) / 100, calls: p.calls }));
  const calls = byPurpose.reduce((s, p) => s + p.calls, 0);
  return {
    byDay: byDay.map((d) => ({ ...d, calls: Math.round(d.costUsd * 90) })),
    byPurpose,
    total: { costUsd: Math.round(total * 100) / 100, inputTokens: calls * 2400, outputTokens: calls * 600, images: 36, calls },
  };
}
