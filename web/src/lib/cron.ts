import { fmtClock } from "./format";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function pad(n: string): string {
  return n.padStart(2, "0");
}

function dayPart(dow: string): string | null {
  if (dow === "*") return "every day";
  if (dow === "1-5") return "on weekdays (Mon to Fri)";
  if (dow === "0,6" || dow === "6,0") return "on weekends";
  if (/^\d$/.test(dow)) return `on ${DAYS[Number(dow) % 7]}`;
  if (/^\d-\d$/.test(dow)) {
    const [a, b] = dow.split("-").map(Number);
    return `${DAYS[(a ?? 0) % 7]} to ${DAYS[(b ?? 0) % 7]}`;
  }
  if (/^\d(,\d)+$/.test(dow)) return `on ${dow.split(",").map((d) => DAYS[Number(d) % 7]).join(", ")}`;
  return null;
}

/** Plain-words explanation of common 5-field cron expressions (times in the app's time zone). */
export function cronToWords(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return "Custom schedule (not a 5-part cron expression)";
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const days = dayPart(dow);
  if (dom === "*" && mon === "*" && days) {
    if (/^\d+$/.test(min) && /^\*\/(\d+)$/.test(hour)) {
      const n = hour.slice(2);
      const at = min === "0" ? "on the hour" : `at ${pad(min)} past`;
      return `Every ${n} hours, ${at}, ${days}`;
    }
    if (/^\d+$/.test(min) && hour === "*") return `Every hour at ${pad(min)} past, ${days}`;
    if (/^\*\/(\d+)$/.test(min) && hour === "*") return `Every ${min.slice(2)} minutes, ${days}`;
    if (/^\d+$/.test(min) && /^\d+(,\d+)*$/.test(hour)) {
      const times = hour.split(",").map((h) => fmtClock(`${h}:${min}`)).join(" and ");
      return `At ${times}, ${days}`;
    }
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && mon === "*" && dow === "*") {
    return `At ${fmtClock(`${hour}:${min}`)} on day ${dom} of every month`;
  }
  return "Custom schedule";
}
