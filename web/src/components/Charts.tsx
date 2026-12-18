import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

type Point = { label: string; value: number };

const W = 640;
const EASE = [0.16, 1, 0.3, 1] as const;

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * p;
}

/** True once the element has scrolled into view (true straight away where IntersectionObserver is missing). */
function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold: 0.25 },
    );
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

function Tip({ show, children }: { show: boolean; children: React.ReactNode }) {
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 4 }}
          transition={{ duration: 0.14 }}
          className="pointer-events-none absolute right-2 top-0 rounded-full bg-ink px-3 py-1 text-[12px] text-bg shadow-card"
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Vertical bars that grow from the baseline. Hover or focus a bar to read its value. */
export function BarChart({
  data,
  height = 180,
  format = (v: number) => String(Math.round(v)),
  color = "var(--color-accent)",
  limit,
  limitLabel,
}: {
  data: Point[];
  height?: number;
  format?: (v: number) => string;
  color?: string;
  limit?: number;
  limitLabel?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const reduce = useReducedMotion();
  const [ref, seen] = useSeen<HTMLDivElement>();
  const padL = 44;
  const padB = 24;
  const padT = 14;
  const innerW = W - padL - 8;
  const innerH = height - padB - padT;
  const max = niceMax(Math.max(...data.map((d) => d.value), limit ?? 0, 0));
  const bw = data.length ? innerW / data.length : innerW;
  const gap = Math.min(8, bw * 0.28);
  const y = (v: number) => padT + innerH - (v / max) * innerH;
  const base = padT + innerH;
  const ticks = [0, max / 2, max];
  const labelEvery = Math.max(1, Math.ceil(data.length / 8));
  const step = Math.min(0.04, 0.6 / Math.max(1, data.length));

  return (
    <div ref={ref} className="relative w-full">
      <svg viewBox={`0 0 ${W} ${height}`} className="h-auto w-full overflow-visible" role="img" aria-label={`Bar chart: ${data.map((d) => `${d.label} ${format(d.value)}`).join(", ")}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - 8} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--color-ink)" : "var(--color-line)"} strokeWidth={t === 0 ? 1.5 : 1} strokeDasharray={t === 0 ? undefined : "2 5"} />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end" fontSize="10.5" fontWeight="600" fill="var(--color-muted)" style={{ fontVariantNumeric: "tabular-nums" }}>
              {format(t)}
            </text>
          </g>
        ))}
        {limit !== undefined && limit > 0 && (
          <motion.g initial={reduce ? false : { opacity: 0 }} animate={seen ? { opacity: 1 } : undefined} transition={{ delay: 0.5 }}>
            <line x1={padL} x2={W - 8} y1={y(limit)} y2={y(limit)} stroke="var(--color-danger)" strokeWidth={1.5} strokeDasharray="6 4" />
            {limitLabel && (
              <text x={W - 10} y={y(limit) - 6} textAnchor="end" fontSize="10" fontWeight="700" letterSpacing="1.2" fill="var(--color-danger)">
                {limitLabel.toUpperCase()}
              </text>
            )}
          </motion.g>
        )}
        {data.map((d, i) => {
          const x = padL + i * bw + gap / 2;
          const w = Math.max(1, bw - gap);
          const h = Math.max(d.value > 0 ? 2 : 0, base - y(d.value));
          const dim = hover !== null && hover !== i;
          return (
            <g
              key={`${d.label}-${i}`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              tabIndex={0}
              aria-label={`${d.label}: ${format(d.value)}`}
              className="outline-none"
            >
              <rect x={padL + i * bw} y={padT} width={bw} height={innerH} fill="transparent" />
              <motion.rect
                x={x}
                width={w}
                fill={hover === i ? "var(--color-ink)" : color}
                initial={reduce ? false : { y: base, height: 0 }}
                animate={seen || reduce ? { y: base - h, height: h, opacity: dim ? 0.35 : 1 } : { y: base, height: 0 }}
                transition={{ y: { type: "spring", stiffness: 200, damping: 24, delay: i * step }, height: { type: "spring", stiffness: 200, damping: 24, delay: i * step }, opacity: { duration: 0.15 } }}
              />
              {i % labelEvery === 0 && (
                <text x={x + w / 2} y={height - 6} textAnchor="middle" fontSize="10.5" fontWeight="600" fill="var(--color-muted)">
                  {d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <Tip show={hover !== null && !!data[hover]}>
        {hover !== null && data[hover] && (
          <>
            {data[hover].label}: <span className="font-semibold">{format(data[hover].value)}</span>
          </>
        )}
      </Tip>
    </div>
  );
}

/** Line chart with one or more series sharing the x axis. Lines draw themselves in. */
export function LineChart({
  labels,
  series,
  height = 200,
  format = (v: number) => String(Math.round(v)),
}: {
  labels: string[];
  series: { name: string; values: number[]; color: string }[];
  height?: number;
  format?: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const reduce = useReducedMotion();
  const [ref, seen] = useSeen<HTMLDivElement>();
  const gid = useId().replace(/:/g, "");
  const padL = 44;
  const padB = 24;
  const padT = 14;
  const innerW = W - padL - 12;
  const innerH = height - padB - padT;
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const n = labels.length;
  const x = (i: number) => padL + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const y = (v: number) => padT + innerH - (v / max) * innerH;
  const labelEvery = Math.max(1, Math.ceil(n / 7));
  const go = seen || !!reduce;

  return (
    <div ref={ref} className="relative w-full">
      <svg
        viewBox={`0 0 ${W} ${height}`}
        className="h-auto w-full overflow-visible"
        role="img"
        aria-label={`Line chart of ${series.map((s) => s.name).join(" and ")}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.round(((px - padL) / innerW) * (n - 1));
          setHover(i >= 0 && i < n ? i : null);
        }}
      >
        <defs>
          {series.map((s, si) => (
            <linearGradient key={s.name} id={`${gid}-g${si}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity="0.22" />
              <stop offset="100%" stopColor={s.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {[0, max / 2, max].map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - 12} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--color-ink)" : "var(--color-line)"} strokeWidth={t === 0 ? 1.5 : 1} strokeDasharray={t === 0 ? undefined : "2 5"} />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end" fontSize="10.5" fontWeight="600" fill="var(--color-muted)">
              {format(t)}
            </text>
          </g>
        ))}
        {labels.map((l, i) =>
          i % labelEvery === 0 ? (
            <text key={`${l}-${i}`} x={x(i)} y={height - 6} textAnchor="middle" fontSize="10.5" fontWeight="600" fill="var(--color-muted)">
              {l}
            </text>
          ) : null,
        )}
        {series.map((s, si) => {
          const d = s.values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
          const area = `${d} L${x(s.values.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
          return (
            <g key={s.name}>
              {si === 0 && (
                <motion.path d={area} fill={`url(#${gid}-g${si})`} initial={reduce ? false : { opacity: 0 }} animate={go ? { opacity: 1 } : undefined} transition={{ duration: 0.8, delay: 0.6 }} />
              )}
              <motion.path
                d={d}
                fill="none"
                stroke={s.color}
                strokeWidth={si === 0 ? 2.5 : 1.75}
                strokeLinejoin="round"
                strokeLinecap="round"
                initial={reduce ? false : { pathLength: 0 }}
                animate={go ? { pathLength: 1 } : undefined}
                transition={{ duration: 1.3, ease: EASE, delay: si * 0.15 }}
              />
              {hover !== null && s.values[hover] !== undefined && (
                <motion.circle
                  cx={x(hover)}
                  cy={y(s.values[hover] ?? 0)}
                  r={4.5}
                  fill="var(--color-panel)"
                  stroke={s.color}
                  strokeWidth={2.5}
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  transition={{ type: "spring", stiffness: 600, damping: 26 }}
                />
              )}
            </g>
          );
        })}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + innerH} stroke="var(--color-ink)" strokeOpacity={0.35} strokeDasharray="2 3" />}
      </svg>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
        {series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-[3px] w-4 rounded-full" style={{ background: s.color }} />
            <span className="font-semibold uppercase tracking-[0.1em] text-[10.5px]">{s.name}</span>
            {hover !== null && <span className="font-semibold tabular-nums text-ink">{format(s.values[hover] ?? 0)}</span>}
          </span>
        ))}
        {hover !== null && <span className="ml-auto font-medium text-ink-2">{labels[hover]}</span>}
      </div>
    </div>
  );
}

/** Horizontal bars, good for "by purpose" or "by platform" breakdowns. Bars slide out from the left. */
export function HBars({ data, format = (v: number) => String(v) }: { data: Point[]; format?: (v: number) => string }) {
  const reduce = useReducedMotion();
  const [ref, seen] = useSeen<HTMLDivElement>();
  const max = Math.max(1e-9, ...data.map((d) => d.value));
  return (
    <div ref={ref} className="space-y-3">
      {data.map((d, i) => (
        <div key={d.label}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-[13px]">
            <span className="truncate font-medium text-ink-2">{d.label}</span>
            <span className="shrink-0 font-semibold tabular-nums text-ink">{format(d.value)}</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-bg-2 ring-1 ring-inset ring-line">
            <motion.div
              className={i === 0 ? "h-full rounded-full bg-accent" : "h-full rounded-full bg-ink"}
              initial={reduce ? false : { width: 0 }}
              animate={seen || reduce ? { width: `${(d.value / max) * 100}%` } : undefined}
              transition={{ type: "spring", stiffness: 140, damping: 22, delay: Math.min(i, 10) * 0.05 }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
