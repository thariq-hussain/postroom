/** Similarity helpers shared by clustering and scoring. */

const STOPWORDS = new Set(
  "a an and are as at be by for from has have how i in is it its new now of on or our the this to up was we what when why will with you your vs via just than into over about after".split(" "),
);

export function titleTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().normalize("NFKD").split(/[^a-z0-9.+#]+/)) {
    const t = raw.replace(/^\.+|\.+$/g, "");
    if (t.length < 2 || STOPWORDS.has(t)) continue;
    out.add(t);
  }
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / (a.size + b.size - inter);
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function embedInput(title: string, summary: string): string {
  return `${title}\n${summary.slice(0, 600)}`;
}
