import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight } from "lucide-react";
import { api, isDemo } from "../api/client";
import { Button, HiTag, Input, compressed } from "../components/ui";
import { errorText } from "../components/toast";
import { appTz } from "../lib/format";

const CYCLE = 4.8;

/** Columns of type being laid down by a roller, on a loop. */
function PressMotif() {
  const reduce = useReducedMotion();
  const cols = [
    [100, 92, 97, 60, 0, 100, 88, 94, 72],
    [96, 100, 84, 0, 100, 91, 98, 66, 0],
    [88, 100, 93, 97, 54, 0, 100, 86, 90],
  ];
  return (
    <div aria-hidden className="relative grid grid-cols-3 gap-4">
      {cols.map((col, c) => (
        <div key={c} className="space-y-[7px]">
          {col.map((w, r) =>
            w === 0 ? (
              <div key={r} className="h-[7px]" />
            ) : (
              <div key={r} className="h-[7px]" style={{ width: `${w}%` }}>
                <motion.div
                  className="h-full origin-left rounded-[1px] bg-accent-ink/35"
                  initial={reduce ? false : { scaleX: 0 }}
                  animate={reduce ? undefined : { scaleX: [0, 1, 1, 0] }}
                  transition={{ duration: CYCLE, times: [0, 0.18, 0.86, 1], delay: (r / col.length) * 1.2 + c * 0.08, repeat: Infinity, repeatDelay: 0.2, ease: [0.65, 0, 0.35, 1] }}
                />
              </div>
            ),
          )}
        </div>
      ))}
      {!reduce && (
        <motion.div
          className="absolute -inset-x-3 h-3 rounded-full bg-hi shadow-card"
          animate={{ top: ["-6%", "102%", "102%"], opacity: [1, 1, 0] }}
          transition={{ duration: CYCLE + 0.2, times: [0, 0.3, 0.4], repeat: Infinity, ease: [0.65, 0, 0.35, 1] }}
        />
      )}
    </div>
  );
}

export function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const qc = useQueryClient();
  const next = sp.get("next");
  const reduce = useReducedMotion();
  const today = new Intl.DateTimeFormat("en-GB", { timeZone: appTz(), weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(password);
      await qc.invalidateQueries({ queryKey: ["me"] });
      nav(next && next.startsWith("/") && !next.startsWith("//") ? next : "/", { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const letters = (word: string, delay: number) =>
    word.split("").map((ch, i) => (
      <motion.span
        key={i}
        className="inline-block"
        initial={reduce ? { opacity: 0 } : { y: "105%" }}
        animate={reduce ? { opacity: 1 } : { y: "0%" }}
        transition={{ type: "spring", stiffness: 300, damping: 26, delay: delay + i * 0.05 }}
      >
        {ch}
      </motion.span>
    ));

  return (
    <div className="grid grid-cols-1 min-h-dvh bg-bg md:grid-cols-[1.15fr_1fr]">
      <section className="relative flex flex-col justify-between overflow-hidden bg-accent px-6 pb-8 pt-6 text-accent-ink md:px-10 md:py-10">
        <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-[0.16em] text-accent-ink/80">
          <span>{today}</span>
          <span>Daily edition</span>
        </div>
        <div className="my-8 md:my-0">
          <h1 aria-label="Postroom" className="font-display font-black uppercase leading-[0.78] tracking-[-0.05em]" style={compressed}>
            <span className="block overflow-hidden text-[29vw] md:text-[13vw] lg:text-[11.5vw]">{letters("Post", 0.05)}</span>
            <span className="block overflow-hidden text-[29vw] md:text-[13vw] lg:text-[11.5vw]">{letters("room", 0.25)}</span>
          </h1>
          <div className="mt-4 h-[3px] bg-accent-ink" />
          <div className="mt-[3px] h-px bg-accent-ink" />
          <p className="mt-3 max-w-md text-[15px] font-medium leading-snug text-accent-ink/90">Find the story, write it in your voice, publish when you say so.</p>
        </div>
        <div className="max-w-sm">
          <PressMotif />
        </div>
      </section>

      <section className="flex items-center justify-center px-6 py-10 md:px-12">
        <motion.form
          onSubmit={submit}
          className="w-full max-w-sm"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 26, delay: 0.35 }}
        >
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">The newsroom door</div>
          <h2 className="mt-2 font-display text-[44px] font-black uppercase leading-[0.86] tracking-[-0.035em] text-ink" style={{ fontVariationSettings: '"wdth" 75' }}>
            Sign in to
            <br />
            the press
          </h2>
          <div className="mb-6 mt-5 h-px bg-line-strong" />
          <label htmlFor="pw" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-2">
            Password
          </label>
          <Input
            id="pw"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Your Postroom password"
            className="h-12 text-[15px]"
          />
          {error && (
            <motion.p initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: [0, -6, 6, -3, 0] }} className="mt-2 text-[13px] font-medium text-danger" role="alert">
              {error}
            </motion.p>
          )}
          <Button type="submit" variant="primary" size="lg" className="mt-4 w-full" loading={busy}>
            Sign in <ArrowRight className="size-4" />
          </Button>
          {isDemo() && (
            <p className="mt-4 flex items-center gap-2 text-[12.5px] text-ink-2">
              <HiTag>Demo</HiTag> Any password works.
            </p>
          )}
          <p className="mt-8 border-t border-line pt-3 text-[12px] leading-relaxed text-faint">Meant for your LAN or Tailscale. Keep it behind Cloudflare Access if exposed.</p>
        </motion.form>
      </section>
    </div>
  );
}
