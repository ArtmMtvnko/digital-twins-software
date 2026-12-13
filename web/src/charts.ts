/**
 * Графіки часових рядів зі сховища історії (робота 3) на базі бібліотеки uPlot.
 * Дані приходять з API історії (pnpm dev:api) — TimescaleDB, усереднені по інтервалах.
 *
 * КП 6: на графіках історії смугами позначено проміжки, коли ML-модель фіксувала аномалію;
 * окремий графік показує прогноз вібрації з 95 % довірчим коридором і час до аварійного порогу.
 */
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

/** Категоріальні кольори серій (у фіксованому порядку): синій, помаранчевий */
const SERIES_COLORS = ['#257de0', '#f47230'];
const THRESHOLD_COLORS = { warning: '#f0b429', alarm: '#e12d39' };
const ANOMALY_FILL = 'rgba(240, 180, 41, 0.18)';
const FORECAST_BAND_FILL = 'rgba(244, 114, 48, 0.18)';
const CHART_HEIGHT = 150;

export interface ChartSpec {
  title: string;
  unit: string;
  series: { sensor: string; label: string }[];
  /** Горизонтальні лінії порогів (пунктир) */
  thresholds?: Threshold[];
}

interface Threshold {
  value: number;
  level: 'warning' | 'alarm';
}

type Point = [timeMs: number, value: number];

export interface HistoryResponse {
  bucketSeconds: number;
  series: Record<string, Point[]>;
}

/** Проміжок аномалії від ML-моделі, мс; end = null — триває */
export interface AnomalyInterval {
  start: number;
  end: number | null;
  reason: string | null;
}

export interface ForecastResponse {
  pump: 'pump1' | 'pump2';
  /** false — насос зараз не працює (у резерві), історія обривається на моменті зупинки */
  runningNow?: boolean;
  criticalVibration?: number;
  trendPerHour?: number;
  /** [хв відносно «зараз», мм/с] */
  history?: [number, number][];
  /** [хв, середнє, нижня межа, верхня межа] */
  forecast: [number, number, number, number][] | null;
  timeToCritical?: { minutes: number; low: number; high: number | null } | null;
  reason?: string;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`API історії: ${response.status}`);
  return (await response.json()) as T;
}

export const fetchHistory = (sensors: string[], minutes: number) =>
  getJson<HistoryResponse>(`/history?sensors=${sensors.join(',')}&minutes=${minutes}`);
export const fetchAnomalies = (minutes: number) =>
  getJson<{ intervals: AnomalyInterval[] }>(`/anomalies?minutes=${minutes}`).then((body) => body.intervals);
export const fetchForecast = () => getJson<ForecastResponse>('/forecast');

/** Спільні налаштування осей: час у 24-годинному форматі, приглушена сітка */
function axes(): uPlot.Axis[] {
  return [
    {
      stroke: '#7b8794',
      grid: { stroke: '#eef1f4' },
      ticks: { show: false },
      values: (_plot, splits) => splits.map((s) => formatTime(s, false)),
    },
    { stroke: '#7b8794', grid: { stroke: '#eef1f4' }, ticks: { show: false }, size: 44 },
  ];
}

function line(label: string, color: string, dash?: number[]): uPlot.Series {
  return {
    label,
    stroke: color,
    width: 2,
    ...(dash ? { dash } : {}),
    points: { show: false },
    value: (_: uPlot, value: number | null) => (value === null ? '—' : value.toFixed(2)),
  };
}

const timeSeries: uPlot.Series = {
  label: 'Час',
  value: (_: uPlot, value: number | null) => (value === null ? '—' : formatTime(value, true)),
};

/** Підпис над графіком і контейнер для uPlot */
function frame(container: HTMLElement, text: string): { title: HTMLElement; host: HTMLElement } {
  const title = document.createElement('div');
  title.className = 'chart-title';
  title.textContent = text;
  const host = document.createElement('div');
  container.append(title, host);
  return { title, host };
}

function resizeWith(container: HTMLElement, plot: uPlot): void {
  new ResizeObserver(() => plot.setSize({ width: container.clientWidth, height: CHART_HEIGHT })).observe(container);
}

// ---------- Графік історії з позначками аномалій ----------

export class HistoryChart {
  private readonly plot: uPlot;
  private anomalies: AnomalyInterval[] = [];

  constructor(
    container: HTMLElement,
    private readonly spec: ChartSpec,
  ) {
    const { host } = frame(container, `${spec.title}, ${spec.unit}`);
    this.plot = new uPlot(
      {
        width: container.clientWidth,
        height: CHART_HEIGHT,
        legend: { show: spec.series.length > 1 },
        cursor: { drag: { x: false, y: false } },
        scales: { x: { time: true }, y: { range: (_plot, _min, max) => yRange(max, spec.thresholds ?? []) } },
        axes: axes(),
        series: [timeSeries, ...spec.series.map((series, i) => line(series.label, SERIES_COLORS[i] ?? SERIES_COLORS[0]!))],
        hooks: {
          // Смуги аномалій малюються під лініями, пороги — поверх
          drawAxes: [(plot) => drawAnomalies(plot, this.anomalies)],
          draw: [(plot) => drawThresholds(plot, spec.thresholds ?? [])],
        },
      },
      [[], ...spec.series.map(() => [])],
      host,
    );
    resizeWith(container, this.plot);
  }

  get sensors(): string[] {
    return this.spec.series.map((series) => series.sensor);
  }

  /** Записати дані: часові мітки серій зводяться до спільної осі X (секунди) */
  setData(history: HistoryResponse, anomalies: AnomalyInterval[]): void {
    this.anomalies = anomalies;
    const lists = this.sensors.map((sensor) => history.series[sensor] ?? []);
    const times = [...new Set(lists.flatMap((list) => list.map(([time]) => time)))].sort((a, b) => a - b);
    const columns = lists.map((list) => {
      const byTime = new Map(list);
      return times.map((time) => byTime.get(time) ?? null);
    });
    this.plot.setData([times.map((time) => time / 1000), ...columns]);
  }
}

// ---------- Графік прогнозу вібрації ----------

export class ForecastChart {
  private readonly plot: uPlot;
  private readonly title: HTMLElement;
  private readonly note: HTMLElement;
  private band: { lower: (number | null)[]; upper: (number | null)[] } = { lower: [], upper: [] };
  private thresholds: Threshold[] = [{ value: 7.1, level: 'alarm' }];

  constructor(container: HTMLElement) {
    ({ title: this.title } = frame(container, 'Прогноз вібрації'));
    const host = container.lastElementChild as HTMLElement;
    this.note = document.createElement('div');
    this.note.className = 'chart-note';
    container.insertBefore(this.note, host);

    this.plot = new uPlot(
      {
        width: container.clientWidth,
        height: CHART_HEIGHT,
        cursor: { drag: { x: false, y: false } },
        scales: { x: { time: true }, y: { range: (_plot, _min, max) => yRange(max, this.thresholds) } },
        axes: axes(),
        series: [
          timeSeries,
          line('Приведена вібрація', SERIES_COLORS[0]!),
          line('Прогноз', SERIES_COLORS[1]!, [6, 4]),
        ],
        hooks: {
          drawAxes: [(plot) => this.drawBand(plot)],
          draw: [(plot) => drawThresholds(plot, this.thresholds), (plot) => drawNow(plot)],
        },
      },
      [[], [], []],
      host,
    );
    resizeWith(container, this.plot);
  }

  setData(response: ForecastResponse): void {
    const pump = response.pump === 'pump1' ? 'насоса 1' : 'насоса 2';
    this.title.textContent = `Прогноз вібрації ${pump} (приведена до номінальних обертів), мм/с`;

    if (!response.forecast || !response.history) {
      this.note.textContent = response.reason ?? 'Прогноз недоступний';
      this.band = { lower: [], upper: [] };
      this.plot.setData([[], [], []]);
      return;
    }

    const critical = response.criticalVibration ?? 7.1;
    this.thresholds = [{ value: critical, level: 'alarm' }];
    const ttc = response.timeToCritical;
    const trend = `тренд зносу ${response.trendPerHour?.toFixed(2)} мм/с за год`;
    this.note.textContent = ttc
      ? `Аварійний поріг ${critical} мм/с: через ≈${Math.round(ttc.minutes)} хв ` +
        `(95 %: ${Math.round(ttc.low)}–${ttc.high === null ? '∞' : Math.round(ttc.high)} хв) · ${trend}`
      : `Тренду зростання немає — поріг не прогнозується · ${trend}`;
    if (response.runningNow === false) {
      this.note.textContent += ' · насос зараз у резерві: знос не зростає, час до порогу — у хвилинах його роботи';
    }

    // Спільна вісь X: історія (хв ≤ 0) і прогноз (хв ≥ 0) відносно моменту запиту
    const now = Date.now() / 1000;
    const x: number[] = [];
    const history: (number | null)[] = [];
    const forecast: (number | null)[] = [];
    const lower: (number | null)[] = [];
    const upper: (number | null)[] = [];
    for (const [minute, value] of [...response.history].sort((a, b) => a[0] - b[0])) {
      x.push(now + minute * 60);
      history.push(value);
      forecast.push(null);
      lower.push(null);
      upper.push(null);
    }
    for (const [minute, mean, low, high] of response.forecast) {
      x.push(now + minute * 60);
      history.push(null);
      forecast.push(mean);
      lower.push(low);
      upper.push(high);
    }
    this.band = { lower, upper };
    this.plot.setData([x, history, forecast]);
  }

  /** 95 % коридор прогнозу — заливка між нижньою й верхньою межами */
  private drawBand(plot: uPlot): void {
    const { lower, upper } = this.band;
    const x = plot.data[0];
    const points: [number, number][] = [];
    for (let i = 0; i < x.length; i++) {
      if (upper[i] != null) points.push([plot.valToPos(x[i]!, 'x', true), plot.valToPos(upper[i]!, 'y', true)]);
    }
    for (let i = x.length - 1; i >= 0; i--) {
      if (lower[i] != null) points.push([plot.valToPos(x[i]!, 'x', true), plot.valToPos(lower[i]!, 'y', true)]);
    }
    if (points.length < 3) return;
    const { ctx, bbox } = plot;
    ctx.save();
    ctx.beginPath();
    ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
    ctx.clip();
    ctx.fillStyle = FORECAST_BAND_FILL;
    ctx.beginPath();
    points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

// ---------- Допоміжне малювання ----------

/** Діапазон осі Y: від нуля, з запасом зверху; пороги завжди в межах графіка */
function yRange(max: number | null, thresholds: Threshold[]): uPlot.Range.MinMax {
  return [0, Math.max(max ?? 1, ...thresholds.map((t) => t.value)) * 1.1];
}

function drawThresholds(plot: uPlot, thresholds: Threshold[]): void {
  const { ctx, bbox } = plot;
  for (const { value, level } of thresholds) {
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

/** Смуги проміжків аномалій (ML) на всю висоту графіка */
function drawAnomalies(plot: uPlot, anomalies: AnomalyInterval[]): void {
  const { ctx, bbox } = plot;
  ctx.save();
  ctx.fillStyle = ANOMALY_FILL;
  for (const { start, end } of anomalies) {
    const left = Math.max(plot.valToPos(start / 1000, 'x', true), bbox.left);
    const right = Math.min(plot.valToPos((end ?? Date.now()) / 1000, 'x', true), bbox.left + bbox.width);
    if (right > left) ctx.fillRect(left, bbox.top, Math.max(right - left, 2 * devicePixelRatio), bbox.height);
  }
  ctx.restore();
}

/** Вертикальна лінія «зараз» на графіку прогнозу */
function drawNow(plot: uPlot): void {
  const { ctx, bbox } = plot;
  const x = plot.valToPos(Date.now() / 1000, 'x', true);
  if (x < bbox.left || x > bbox.left + bbox.width) return;
  ctx.save();
  ctx.strokeStyle = '#52606d';
  ctx.lineWidth = devicePixelRatio;
  ctx.beginPath();
  ctx.moveTo(x, bbox.top);
  ctx.lineTo(x, bbox.top + bbox.height);
  ctx.stroke();
  ctx.restore();
}

/** Час у 24-годинному форматі; з датою — для підказки під курсором */
function formatTime(seconds: number, withDate: boolean): string {
  const date = new Date(seconds * 1000);
  const time = date.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  return withDate ? `${date.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' })} ${time}` : time;
}
