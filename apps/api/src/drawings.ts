/** Chart drawings a user makes while replaying a backtest. Validated before storing. */
export const DRAWING_TYPES = ["hline", "trend", "rect", "note"] as const;
export const DRAWING_COLORS = ["#4d8dff", "#34b67a", "#e2555a", "#d6aa4b", "#c084fc", "#e5e9f2"] as const;
export const MAX_DRAWINGS = 300;

export interface Drawing {
  id: string;
  type: (typeof DRAWING_TYPES)[number];
  color: string;
  t1: number;
  p1: number;
  t2?: number;
  p2?: number;
  text?: string;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function validateDrawings(input: unknown): { ok: true; drawings: Drawing[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: "drawings must be a list." };
  if (input.length > MAX_DRAWINGS) return { ok: false, error: `At most ${MAX_DRAWINGS} drawings per run.` };
  const out: Drawing[] = [];
  for (const [i, raw] of input.entries()) {
    const d = raw as Record<string, unknown>;
    const bad = (why: string) => ({ ok: false as const, error: `Drawing ${i + 1}: ${why}` });
    if (typeof d?.id !== "string" || !/^[\w-]{1,40}$/.test(d.id)) return bad("invalid id.");
    if (!DRAWING_TYPES.includes(d.type as Drawing["type"])) return bad("unknown type.");
    if (!DRAWING_COLORS.includes(d.color as (typeof DRAWING_COLORS)[number])) return bad("unknown colour.");
    if (!finite(d.t1) || !finite(d.p1)) return bad("needs a time and price.");
    const two = d.type === "trend" || d.type === "rect";
    if (two && (!finite(d.t2) || !finite(d.p2))) return bad("needs two points.");
    if (d.type === "note" && (typeof d.text !== "string" || !d.text.trim() || d.text.length > 80)) return bad("note text must be 1–80 characters.");
    out.push({
      id: d.id,
      type: d.type as Drawing["type"],
      color: d.color as string,
      t1: d.t1,
      p1: d.p1,
      ...(two ? { t2: d.t2 as number, p2: d.p2 as number } : {}),
      ...(d.type === "note" ? { text: (d.text as string).trim() } : {}),
    });
  }
  return { ok: true, drawings: out };
}
