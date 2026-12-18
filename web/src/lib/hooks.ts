import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useToast } from "../components/toast";

/** A mutation that shows a toast on success or error and refreshes the given queries. */
export function useAction<TArgs, TRes>(
  fn: (args: TArgs) => Promise<TRes>,
  opts: {
    success?: string | ((res: TRes, args: TArgs) => string | null);
    invalidate?: QueryKey[];
    onSuccess?: (res: TRes, args: TArgs) => void;
    onError?: (err: unknown, args: TArgs) => void;
    silentError?: boolean;
  } = {},
) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (res, args) => {
      const msg = typeof opts.success === "function" ? opts.success(res, args) : opts.success;
      if (msg) toast.success(msg);
      opts.onSuccess?.(res, args);
      await Promise.all((opts.invalidate ?? []).map((k) => qc.invalidateQueries({ queryKey: k })));
    },
    onError: (err, args) => {
      if (!opts.silentError) toast.error(err);
      opts.onError?.(err, args);
    },
  });
}

/**
 * Scroll to the element named by the URL hash (for example /accounts#account-x) once `ready`,
 * and flash a highlighter ring on it. React Router does not do this for client-side links.
 */
export function useHashScroll(ready: boolean, prefix = "") {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || !hash || !hash.startsWith(`#${prefix}`)) return;
    const el = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    el.classList.add("ring-4", "ring-hi");
    const t = window.setTimeout(() => el.classList.remove("ring-4", "ring-hi"), 1800);
    return () => window.clearTimeout(t);
  }, [ready, hash, prefix]);
}

/** Returns value after it stops changing for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

export type SaveState = { status: "idle" | "dirty" | "saving" | "saved" | "error"; at?: Date; error?: string };

/**
 * Debounced autosave. Call `change(next)` on every edit; `save(value)` runs after `delay` ms of quiet.
 * `flush()` saves immediately (e.g. before approving).
 */
export function useAutosave<T>(save: (v: T) => Promise<void>, delay = 900) {
  const [state, setState] = useState<SaveState>({ status: "idle" });
  const pending = useRef<{ value: T } | null>(null);
  const timer = useRef<number | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;

  async function run() {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    if (inflight.current) await inflight.current;
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    setState({ status: "saving" });
    const job = saveRef
      .current(p.value)
      .then(() => setState(pending.current ? { status: "dirty" } : { status: "saved", at: new Date() }))
      .catch((e: unknown) => setState({ status: "error", error: e instanceof Error ? e.message : "Save failed" }));
    inflight.current = job;
    await job;
    inflight.current = null;
  }

  function change(value: T) {
    pending.current = { value };
    setState({ status: "dirty" });
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void run(), delay);
  }

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
      if (pending.current) void saveRef.current(pending.current.value);
    },
    [],
  );

  return { state, change, flush: run, hasPending: () => pending.current !== null || inflight.current !== null };
}
