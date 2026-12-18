/** Shared by the account checks and the website reports, so neither prints a key, a token or a full URL. */

/** Remove anything that looks like a credential from a provider message, and cap its length. */
export function scrub(message: string, secrets: string[] = []): string {
  let out = message;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[hidden]");
  out = out
    .replace(/(bearer|token|basic)\s+[A-Za-z0-9._~+/=:-]{8,}/gi, "$1 [hidden]")
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot[hidden]")
    .replace(/[A-Za-z0-9_-]{24,}/g, "[hidden]")
    .replace(/https?:\/\/\S+/g, (u) => {
      try {
        return new URL(u).host;
      } catch {
        return "[link]";
      }
    })
    .replace(/\s+/g, " ")
    .trim();
  return out.length > 200 ? `${out.slice(0, 200)}...` : out;
}
