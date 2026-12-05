/**
 * Графіки часових рядів зі сховища історії (робота 3) на базі бібліотеки uPlot.
 * Дані приходять з API історії (pnpm dev:api) — TimescaleDB, усереднені по інтервалах.
 */
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

/** Категоріальні кольори серій (у фіксованому порядку): синій, помаранчевий */
const SERIES_COLORS = ['#257de0', '#f47230'];
const THRESHOLD_COLORS = { warning: '#f0b429', alarm: '#e12d39' };
const CHART_HEIGHT = 150;

export interface ChartSpec {
  title: string;
  unit: string;
  series: { sensor: string; label: string }[];
  /** Горизонтальні лінії порогів (пунктир) */
  thresholds?: { value: number; level: 'warning' | 'alarm' }[];
}

type Point = [timeMs: number, value: number];

export interface HistoryResponse {
  bucketSeconds: number;
  series: Record<string, Point[]>;
}

export async function fetchHistory(sensors: string[], minutes: number): Promise<HistoryResponse> {
  const response = await fetch(`/history?sensors=${sensors.join(',')}&minutes=${minutes}`);
  if (!response.ok) throw new Error(`API історії: ${response.status}`);
  return (await response.json()) as HistoryResponse;
}

export class HistoryChart {
  private readonly plot: uPlot;

  constructor(
    container: HTMLElement,
    private readonly spec: ChartSpec,
  ) {
    const title = document.createElement('div');
    title.className = 'chart-title';
    title.textContent = `${spec.title}, ${spec.unit}`;
    const host = document.createElement('div');
    container.append(title, host);

    this.plot = new uPlot(
      {
        width: container.clientWidth,
        height: CHART_HEIGHT,
        legend: { show: spec.series.length > 1 },
        cursor: { drag: { x: false, y: false } },
        scales: { x: { time: true }, y: { range: (_plot, min, max) => this.yRange(min, max) } },
        axes: [
          {
            stroke: '#7b8794',
            grid: { stroke: '#eef1f4' },
            ticks: { show: false },
            values: (_plot, splits) => splits.map((s) => formatTime(s, false)),
          },
          { stroke: '#7b8794', grid: { stroke: '#eef1f4' }, ticks: { show: false }, size: 44 },
        ],
        series: [
          { label: 'Час', value: (_: uPlot, value: number | null) => (value === null ? '—' : formatTime(value, true)) },
          ...spec.series.map((series, i) => ({
            label: series.label,
            stroke: SERIES_COLORS[i] ?? '#257de0',
            width: 2,
            points: { show: false },
            value: (_: uPlot, value: number | null) => (value === null ? '—' : value.toFixed(2)),
          })),
        ],
        hooks: { draw: [(plot) => this.drawThresholds(plot)] },
      },
      [[], ...spec.series.map(() => [])],
      host,
    );

    new ResizeObserver(() => this.plot.setSize({ width: container.clientWidth, height: CHART_HEIGHT })).observe(container);
  }

  get sensors(): string[] {
    return this.spec.series.map((series) => series.sensor);
  }

  /** Записати дані: часові мітки серій зводяться до спільної осі X (секунди) */
  setData(history: HistoryResponse): void {
    const lists = this.sensors.map((sensor) => history.series[sensor] ?? []);
    const times = [...new Set(lists.flatMap((list) => list.map(([time]) => time)))].sort((a, b) => a - b);
    const columns = lists.map((list) => {
      const byTime = new Map(list);
      return times.map((time) => byTime.get(time) ?? null);
    });
    this.plot.setData([times.map((time) => time / 1000), ...columns]);
  }

  /** Діапазон осі Y: від нуля, з запасом зверху; пороги завжди в межах графіка */
  private yRange(_min: number | null, max: number | null): uPlot.Range.MinMax {
    const thresholds = (this.spec.thresholds ?? []).map((threshold) => threshold.value);
    const top = Math.max(max ?? 1, ...thresholds) * 1.1;
    return [0, top];
  }

  private drawThresholds(plot: uPlot): void {
    const { ctx, bbox } = plot;
    for (const { value, level } of this.spec.thresholds ?? []) {
      const y = plot.valToPos(value, 'y', true);
      if (y < bbox.top || y > bbox.top + bbox.height) continue;
      ctx.save();
      ctx.strokeStyle = THRESHOLD_COLORS[level];
      ctx.lineWidth = 1.5 * devicePixelRatio;
      ctx.setLineDash([6 * devicePixelRatio, 4 * devicePixelRatio]);
      ctx.beginPath();
      ctx.moveTo(bbox.left, y);
      ctx.lineTo(bbox.left + bbox.width, y);
      ctx.stroke();
      ctx.restore();
    }
  }
}

/** Час у 24-годинному форматі; з датою — для підказки під курсором */
function formatTime(seconds: number, withDate: boolean): string {
  const date = new Date(seconds * 1000);
  const time = date.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  return withDate ? `${date.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' })} ${time}` : time;
}
