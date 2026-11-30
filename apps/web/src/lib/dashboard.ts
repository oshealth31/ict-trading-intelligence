/** Small display helpers for the unified dashboard. */

export const NO_TRADE = "NO TRADE — The required ICT conditions have not been confirmed.";

export function biasLabel(b: string): "Bullish" | "Bearish" | "Neutral" {
  return b === "bullish" ? "Bullish" : b === "bearish" ? "Bearish" : "Neutral";
}

/** How a headline should look: nothing qualifying, developing/study-only, or recommended/confirmed. */
export function dashboardTone(headline: string): "none" | "watch" | "recommended" {
  if (headline === NO_TRADE || headline.startsWith("No ")) return "none";
  if (headline.includes("recommended setup") || (headline.includes("confirmed setup") && !headline.includes("study only"))) return "recommended";
  return "watch";
}

export function ago(sec: number): string {
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  return `${Math.floor(sec / 86400)} d ago`;
}

export function inMinutes(sec: number): string {
  if (sec <= 0) return "now";
  if (sec < 3600) return `in ${Math.ceil(sec / 60)} min`;
  if (sec < 86400) return `in ${Math.round(sec / 3600)} h`;
  return `in ${Math.round(sec / 86400)} d`;
}
