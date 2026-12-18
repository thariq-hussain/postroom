/** Light haptic tick on phones that support it. Silent everywhere else. */
export function buzz(pattern: number | number[] = 8): void {
  try {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate(pattern);
  } catch {
    /* not allowed in this frame */
  }
}
