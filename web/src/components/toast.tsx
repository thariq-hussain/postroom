import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion, type PanInfo } from "motion/react";
import { Check, Info, TriangleExclamationPoint, X } from "lucide-react";
import { cx } from "./ui";

type ToastKind = "success" | "error" | "info";
type ToastItem = { id: number; kind: ToastKind; text: string };
type ToastApi = { success: (t: string) => void; error: (t: unknown) => void; info: (t: string) => void };

const Ctx = createContext<ToastApi | null>(null);

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "Something went wrong.";
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const reduce = useReducedMotion();
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (kind: ToastKind, text: string) => {
      const id = ++seq.current;
      setItems((xs) => [...xs.slice(-2), { id, kind, text }]);
      window.setTimeout(() => dismiss(id), kind === "error" ? 7000 : 3500);
    },
    [dismiss],
  );
  const api = useMemo<ToastApi>(
    () => ({
      success: (t) => push("success", t),
      error: (e) => push("error", errorText(e)),
      info: (t) => push("info", t),
    }),
    [push],
  );
  return (
    <Ctx.Provider value={api}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+6.25rem)] z-[80] flex flex-col items-center gap-2 px-4 fold:bottom-6 fold:items-end fold:px-6">
        <AnimatePresence initial={false}>
          {items.map((t) => (
            <motion.div
              key={t.id}
              layout={!reduce}
              role={t.kind === "error" ? "alert" : "status"}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.9, transition: { duration: 0.16 } }}
              transition={{ type: "spring", stiffness: 420, damping: 32 }}
              drag={reduce ? false : "x"}
              dragSnapToOrigin
              dragElastic={0.6}
              onDragEnd={(_: unknown, info: PanInfo) => {
                if (Math.abs(info.offset.x) > 90 || Math.abs(info.velocity.x) > 500) dismiss(t.id);
              }}
              className={cx(
                "pointer-events-auto flex w-full max-w-sm cursor-grab touch-pan-y items-center gap-3 rounded-full py-2 pl-2 pr-3 text-[13.5px] shadow-card active:cursor-grabbing",
                t.kind === "error" ? "bg-danger text-accent-ink" : "bg-ink text-bg",
              )}
            >
              <span
                className={cx(
                  "flex size-7 shrink-0 items-center justify-center rounded-full",
                  t.kind === "success" && "bg-hi text-hi-ink",
                  t.kind === "error" && "bg-accent-ink/20 text-accent-ink",
                  t.kind === "info" && "bg-accent text-accent-ink",
                )}
              >
                {t.kind === "success" && <Check className="size-4" strokeWidth={3} />}
                {t.kind === "error" && <TriangleExclamationPoint className="size-4" />}
                {t.kind === "info" && <Info className="size-4" />}
              </span>
              <span className="min-w-0 flex-1 font-medium leading-snug">{t.text}</span>
              <button type="button" onClick={() => dismiss(t.id)} className="shrink-0 rounded-full p-1 opacity-60 transition hover:opacity-100" aria-label="Dismiss">
                <X className="size-4" />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Ctx.Provider>
  );
}

export function useToast(): ToastApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useToast outside ToastProvider");
  return v;
}
