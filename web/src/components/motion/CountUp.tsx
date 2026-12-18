import { useEffect, useRef, useState } from "react";
import { animate, useReducedMotion } from "motion/react";

const defaultFormat = (n: number) => Math.round(n).toLocaleString("en-US");

/** A number that counts up from 0 when it mounts and glides between values after that. */
export function CountUp({ value, format = defaultFormat, className }: { value: number; format?: (n: number) => string; className?: string }) {
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(reduce ? value : 0);
  const from = useRef(reduce ? value : 0);

  useEffect(() => {
    if (reduce || !Number.isFinite(value)) {
      from.current = value;
      setShown(value);
      return;
    }
    const controls = animate(from.current, value, {
      duration: Math.min(1.4, 0.6 + Math.abs(value - from.current) / 400),
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => {
        from.current = v;
        setShown(v);
      },
    });
    return () => controls.stop();
  }, [value, reduce]);

  return <span className={["tabular-nums", className].filter(Boolean).join(" ")}>{format(shown)}</span>;
}
