/**
 * Text with highlighter marks: the phrases Postroom picked from a story's summary are drawn with a marker
 * look so a long summary can be skimmed. The text itself is never changed; a phrase that is not found
 * word for word is ignored.
 */
export type Piece = { text: string; marked: boolean };

export function splitMarked(text: string, phrases: readonly string[] = []): Piece[] {
  const spans: { start: number; end: number }[] = [];
  for (const p of phrases) {
    if (!p) continue;
    const start = text.indexOf(p);
    if (start < 0) continue;
    const end = start + p.length;
    if (spans.some((s) => start < s.end && end > s.start)) continue;
    spans.push({ start, end });
  }
  spans.sort((a, b) => a.start - b.start);
  const out: Piece[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.start > at) out.push({ text: text.slice(at, s.start), marked: false });
    out.push({ text: text.slice(s.start, s.end), marked: true });
    at = s.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), marked: false });
  return out;
}

export function Marked({ text, phrases }: { text: string; phrases?: readonly string[] }) {
  return (
    <>
      {splitMarked(text, phrases).map((p, i) =>
        p.marked ? (
          <mark key={i} className="marker" style={{ animationDelay: `${120 + i * 90}ms` }}>
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}
