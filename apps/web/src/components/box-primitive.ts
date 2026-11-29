import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, Time, UTCTimestamp } from "lightweight-charts";
import type { OverlayBox } from "@/lib/overlays";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/**
 * Draws shaded zones (FVGs, order blocks, premium/discount) behind the
 * candles. A box with `to: null` extends to the right edge.
 */
export class BoxesPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private request: (() => void) | null = null;
  private boxes: OverlayBox[] = [];

  setBoxes(boxes: OverlayBox[]) {
    this.boxes = boxes;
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
        zOrder: () => "bottom" as const,
        renderer: () => ({
          draw: () => undefined,
          drawBackground(target: Target) {
            const chart = self.chart;
            const series = self.series;
            if (!chart || !series) return;
            target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
              const ts = chart.timeScale();
              for (const b of self.boxes) {
                const x1 = ts.timeToCoordinate(b.from as UTCTimestamp);
                const x2 = b.to === null ? null : ts.timeToCoordinate(b.to as UTCTimestamp);
                const y1 = series.priceToCoordinate(b.high);
                const y2 = series.priceToCoordinate(b.low);
                if (y1 === null || y2 === null) continue;
                const left = (x1 ?? 0) * hr;
                const right = x2 === null ? bitmapSize.width : x2 * hr;
                if (right <= left) continue;
                const top = Math.min(y1, y2) * vr;
                const h = Math.max(1, Math.abs(y2 - y1) * vr);
                const pd = b.id === "premium" || b.id === "discount";
                ctx.fillStyle = `rgba(${b.color},${pd ? 0.05 : 0.14})`;
                ctx.fillRect(left, top, right - left, h);
                if (!pd) {
                  ctx.strokeStyle = `rgba(${b.color},0.45)`;
                  ctx.lineWidth = hr;
                  ctx.strokeRect(left, top, right - left, h);
                }
                ctx.fillStyle = `rgba(${b.color},${pd ? 0.55 : 0.9})`;
                ctx.font = `${10 * vr}px ui-sans-serif, system-ui, sans-serif`;
                ctx.fillText(b.label, left + 4 * hr, top + 11 * vr);
              }
            });
          },
        }),
      },
    ];
  }
}
