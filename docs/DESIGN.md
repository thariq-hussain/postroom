# Postroom design language: "Press room"

This is the design system reference for Postroom's web app and phone app. Every screen follows it. The aim is a tool
that feels designed and fluid, with confident type, real motion and swipe actions, and none of the generic AI-template
look.

## What to avoid (the AI-template look)
- Dark slate panels with a neon mint or purple accent, soft glows, glassmorphism, gradient blobs.
- Rows of identical rounded cards with an icon in a tinted square, a title and a grey subtitle.
- Emoji as decoration, sparkle icons, "AI" badges, centred hero text with a gradient word.
- Cream paper with a serif and a rust accent (the other cliché).
- Everything the same size. Timid type. Uniform 12px radius on everything.

## Identity
A newsroom printing press crossed with a phone-first tool. Confident editorial type, hard rules, one loud field colour,
a highlighter for what needs you.

- **Paper** `bg` and **ink** `ink`. Cards are `panel` with a 1px `line` rule. Prefer rules and dividers over boxes and shadows.
- **Cobalt** `accent`: the press field. Used as a full-bleed block for the one primary thing on a screen (today's issue
  header, the approve slider track, the active tab pill). Text on it is `accent-ink` (white).
- **Highlighter** `hi` with `hi-ink`: marks what needs the user (pending count, the "needs you" chip, a selected story).
  Used sparingly, like a marker pen: often as a skewed underline or a block behind a word.
- **Red** `danger` for failures and the kill switch. `ok` green and `warn` amber for status only.
- Light paper by day, ink by night: the theme follows the device's light or dark setting.

## Colour tokens

Defined as CSS variables in `web/src/index.css` and mapped to Tailwind colours there.

| Token (Tailwind) | Light | Dark | Use |
|---|---|---|---|
| `bg` | #F2F1EC | #0C0C11 | Page paper |
| `bg-2` | #E9E7DF | #14141B | Second paper tone |
| `panel` | #FFFFFF | #17171F | Cards and sheets |
| `panel-2` | #F7F6F2 | #1E1E28 | Nested surfaces |
| `line` / `line-strong` | #DCD9CF / #C4C0B3 | #2A2A35 / #3A3A48 | Rules and dividers |
| `ink` / `ink-2` | #0D0D12 / #33333D | #F2F1EC / #CFCDC6 | Text |
| `muted` / `faint` | #6F6D68 / #9D9A92 | #8F8D87 / #5F5E5A | Secondary text, captions |
| `accent` / `accent-deep` | #2340FF / #1527B8 | #4058FF / #2340FF | Cobalt press field |
| `accent-ink` | #FFFFFF | #FFFFFF | Text on cobalt |
| `hi` / `hi-ink` | #E4FF3B / #0D0D12 | #E4FF3B / #0D0D12 | Highlighter |
| `ok` | #0F9D58 | #3DDC84 | Success status |
| `warn` | #D98A00 | #FFB020 | Warning status |
| `danger` | #FF3B30 | #FF5A4F | Failures, kill switch |

Tailwind classes exist for all tokens: `bg-bg bg-bg-2 bg-panel bg-panel-2 bg-panel-3 border-line border-line-strong
text-ink text-ink-2 text-muted text-faint bg-accent bg-accent-deep text-accent-ink bg-hi text-hi-ink text-ok text-warn
text-danger shadow-card`. Older names (`panel`, `accent`, `info`) still work. Never write raw hex in components; use
tokens so dark mode works.

## Type
- Display: `font-display` (Archivo variable, has a width axis). Big, tight, condensed or expanded:
  `style={{ fontVariationSettings: '"wdth" 75' }}` for condensed headlines (62 to 125 allowed), weight 800 to 900,
  `tracking-[-0.03em]`, `leading-[0.9]`. Page titles are huge (text-5xl to text-7xl on desktop, text-4xl on phone) and
  uppercase is fine for short labels.
- Body: `font-sans` (Inter Tight). Numbers use `tabular-nums`.
- Small labels: uppercase, `text-[11px] tracking-[0.14em] font-semibold text-muted`. Use them like newspaper section
  heads, with a rule beside them.
- Mix scale aggressively: a 72px number next to an 11px caps label.
- Fonts are bundled with the app (`@fontsource-variable/archivo`, `@fontsource-variable/inter-tight`); no remote fonts.

## Shape and layout
- Radii: big things 28px (sheets, the hero card, the swipe deck card), controls are pills (full), small chips 8px. Not
  everything 12px.
- Asymmetric editorial grids. Numbers and counters as big typographic elements, not tiles.
- Mobile first (390px wide) with a bottom tab bar; desktop gets a left rail. Both must look designed.
- Window classes (`src/lib/layout.ts`): below 600px is a phone (one column, bottom tabs); 600 to 1023px is a wide
  phone, foldable or small tablet (two panes, slim rail; Tailwind breakpoint `fold:`); 1024px and up is desktop.
- Foldable postures, where the browser supports the Viewport Segments API: `book:` (folded like a book, panes split at
  the hinge) and `tabletop:` (folded like a laptop). `installed:` targets the installed app (standalone or full screen).
- Images (story banners) are shown large, edge to edge inside their card.

## Motion
The `motion` package, v15: `import { motion, AnimatePresence, useMotionValue, useTransform, animate, LayoutGroup, useReducedMotion } from "motion/react"`.

- Springs, not linear easing: `{ type: "spring", stiffness: 420, damping: 34 }` for UI, softer
  `{ stiffness: 260, damping: 26 }` for cards.
- Page transitions: content slides and fades in (y: 12 to 0, opacity 0 to 1), lists stagger (0.03s per item, max 10).
- Shared layout: `layoutId` for the active tab pill, a selected chip, a card expanding into a detail.
- Numbers count up when they appear. Charts draw in (bars grow, lines stroke).
- Press feedback on every tappable thing: `whileTap={{ scale: 0.97 }}`.
- Respect `useReducedMotion()`: when true, skip movement and keep fades.
- Haptics: call `buzz()` from `src/lib/haptics.ts` on commits (approve, pick, skip, delete). It wraps
  `navigator.vibrate` in try/catch.

## Gestures
- **Swipe deck** for the morning shortlist: a stack of story cards. Drag right to pick (cobalt "PICK" stamp fades in,
  card tilts), left to skip (red "SKIP" stamp), up to open details. Buttons do the same for people who do not swipe.
  Undo the last swipe.
- **Slide to approve**: a cobalt track with a thumb; drag to the end to approve and schedule. The track fills with
  highlighter as you drag. Snaps back if released early. Also keyboard accessible (Enter).
- **Swipe rows** in lists (Queue, Inbox, Sources): swipe left reveals Skip or Pause in red, swipe right reveals Approve
  or Run now in cobalt.
- **Bottom sheets** on phone instead of modals: drag down to dismiss, with a grab handle.
- **Platform preview carousel**: swipe horizontally between LinkedIn, X, Threads, Instagram, Blog and Newsletter
  previews, each drawn like that app's real post card. Dots or a scrubber show position.
- **Pull to refresh** on Today and Queue (spring overshoot, spinner rotates with pull distance).
- Every gesture has a button or key alternative.

## Copy
- Plain, short, human. No em dashes anywhere. No exclamation marks in UI copy. No "AI-powered", no sparkles.
- Speak to the user as "you". Times are shown in the app time zone and labelled with it where it matters.
- The demo is a preview: nothing posts. Keep the demo banner that says so.

## Rules for changes to the web app
- Keep the API client (`src/api/*`) and its types in step with the server (see [CONTRACTS.md](CONTRACTS.md)). Demo
  mode (`VITE_DEMO=1`) must keep working with mock data.
- The preview build (`build:preview`) runs inside a sandboxed iframe: no `alert`, `confirm`, `prompt`, no remote images,
  no remote fonts, no `window.open`. The router is a MemoryRouter in preview builds.
- `pnpm --filter @postroom/web typecheck`, `pnpm --filter @postroom/web test` and `pnpm --filter @postroom/web build:preview`
  must pass.
