import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import { rgba, type Drawing } from "@/lib/drawings";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/**
 * Renders the user's drawings (lines, zones, notes) on top of the candles.
 * Times are converted with `timeToX`, which also handles points between or
 * beyond the bars on screen, so drawings survive timeframe changes.
 */
export class DrawingsPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private request: (() => void) | null = null;
  private drawings: Drawing[] = [];
  private preview: Drawing | null = null;
  private timeToX: (t: number) => number | null = () => null;
  private decimals = 5;

  set(drawings: Drawing[], preview: Drawing | null, timeToX: (t: number) => number | null, decimals: number) {
    this.drawings = drawings;
    this.preview = preview;
    this.timeToX = timeToX;
    this.decimals = decimals;
    this.request?.();
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.request = p.requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this.request = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    const self = this;
    return [
      {
        zOrder: () => "top" as const,
        renderer: () => ({
          draw(target: Target) {
            const series = self.series;
            if (!series) return;
            target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
              const all = self.preview ? [...self.drawings, self.preview] : self.drawings;
              for (const d of all) {
                const dashed = d === self.preview;
                const y1 = series.priceToCoordinate(d.p1);
                const x1 = self.timeToX(d.t1);
                if (y1 === null) continue;
                ctx.save();
                ctx.lineWidth = Math.max(1, 1.5 * hr);
                ctx.strokeStyle = rgba(d.color, dashed ? 0.7 : 1);
                ctx.setLineDash(dashed ? [6 * hr, 4 * hr] : []);
                ctx.font = `${11 * vr}px ui-sans-serif, system-ui, sans-serif`;
                if (d.type === "hline") {
                  const y = Math.round(y1 * vr) + 0.5;
                  ctx.beginPath();
                  ctx.moveTo(0, y);
                  ctx.lineTo(bitmapSize.width, y);
                  ctx.stroke();
                  ctx.fillStyle = rgba(d.color, 0.9);
                  ctx.fillText(d.p1.toFixed(self.decimals), 6 * hr, y - 4 * vr);
                } else if ((d.type === "trend" || d.type === "rect") && d.t2 !== undefined && d.p2 !== undefined) {
                  const x2 = self.timeToX(d.t2);
                  const y2 = series.priceToCoordinate(d.p2);
                  if (x1 === null || x2 === null || y2 === null) {
                    ctx.restore();
                    continue;
                  }
                  if (d.type === "trend") {
                    ctx.beginPath();
                    ctx.moveTo(x1 * hr, y1 * vr);
                    ctx.lineTo(x2 * hr, y2 * vr);
                    ctx.stroke();
                    for (const [x, y] of [[x1, y1], [x2, y2]] as const) {
                      ctx.fillStyle = rgba(d.color, 1);
                      ctx.beginPath();
                      ctx.arc(x * hr, y * vr, 2.5 * hr, 0, Math.PI * 2);
                      ctx.fill();
                    }
                  } else {
                    const left = Math.min(x1, x2) * hr;
                    const top = Math.min(y1, y2) * vr;
                    const w = Math.abs(x2 - x1) * hr;
                    const h = Math.abs(y2 - y1) * vr;
                    ctx.fillStyle = rgba(d.color, 0.14);
                    ctx.fillRect(left, top, w, h);
                    ctx.strokeRect(left, top, w, h);
                  }
                } else if (d.type === "note" && x1 !== null) {
                  const x = x1 * hr;
                  const y = y1 * vr;
                  const text = d.text ?? "";
                  const pad = 4 * hr;
                  const tw = ctx.measureText(text).width;
                  ctx.fillStyle = rgba(d.color, 1);
                  ctx.beginPath();
                  ctx.arc(x, y, 3 * hr, 0, Math.PI * 2);
                  ctx.fill();
                  ctx.fillStyle = "rgba(10,15,28,0.85)";
                  ctx.fillRect(x + 6 * hr, y - 9 * vr, tw + pad * 2, 16 * vr);
                  ctx.fillStyle = rgba(d.color, 1);
                  ctx.fillText(text, x + 6 * hr + pad, y + 3 * vr);
                }
                ctx.restore();
              }
            });
          },
        }),
      },
    ];
  }
}
