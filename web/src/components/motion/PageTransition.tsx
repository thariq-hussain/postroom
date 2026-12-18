import type { ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";

/** Page enter animation: content rises 12px and fades in on a soft spring. Key it by location. */
export function PageTransition({ children }: { children: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduce ? { duration: 0.15 } : { type: "spring", stiffness: 260, damping: 26, opacity: { duration: 0.22 } }}
    >
      {children}
    </motion.div>
  );
}
