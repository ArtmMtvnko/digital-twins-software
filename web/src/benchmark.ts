/**
 * Вимірювання продуктивності візуалізації: частота кадрів за різної кількості оновлень на секунду.
 *
 * Запуск: відкрити сцену з параметром ?bench (http://localhost:5173/?bench).
 * Замість Ditto дані генеруються в самому браузері: на кожному рівні навантаження застосунок
 * отримує задану кількість оновлень двійників за секунду (як події SSE) і проходить повний
 * шлях обробки — стан двійника, рівні, кольори, анімація, дашборд, сповіщення.
 * Для кожного рівня вимірюються частота кадрів і час обробки оновлень.
 *
 * Прихована вкладка або перекрите вікно браузер не малює, і вимірювання стає хибним.
 * Якщо під час рівня сторінка ховалась або кадри зупинялись, рівень повторюється.
 */
import type { Thing } from '../../src/ditto/client.ts';
import type { StationScene } from './scene.ts';
import { NAMESPACE, type ThingName, type TwinSource } from './twin-source.ts';

/** Рівні навантаження, оновлень двійників за секунду (0 — лише рендеринг сцени) */
const RATES = [0, 1, 10, 50, 100, 500, 1000, 2000];
const WARMUP_S = 1;
const MEASURE_S = 5;
const TICK_MS = 10;
/** Пауза між кадрами, довша за цю, означає, що браузер не малював (вкладку чи вікно приховано) */
const MAX_FRAME_GAP_MS = 500;
const MAX_ATTEMPTS = 3;

export interface BenchmarkResult {
  rate: number;
  actualRate: number;
  fps: number;
  /** Частота кадрів у найгіршому 1 % кадрів */
  fpsLow1: number;
  frameP95Ms: number;
  /** Середній час обробки одного оновлення */
  updateMs: number;
  /** Частка часу, витраченого на обробку оновлень */
  updateLoad: number;
  /** false — виміряти не вдалося (сторінка весь час була прихована) */
  valid: boolean;
}

/** Повний початковий стан двійників (типові значення нормальної роботи) */
const INITIAL: Record<ThingName, NonNullable<Thing['features']>> = {
  station: {
    summary: {
      properties: { runningPumps: 1, pressureStatus: 'normal', pressureBoost: 2.9, specificEnergy: 0.13, stale: false },
    },
  },
  inlet: { hydraulics: { properties: { pressure: 2.1, dryRun: false } } },
  pump1: {
    operation: { properties: { state: 'running' } },
    hydraulics: { properties: { speed: 2650 } },
    electrical: { properties: { power: 8.4 } },
    condition: {
      properties: { vibration: 1.4, bearingTemperature: 48, vibrationLevel: 'normal', temperatureLevel: 'normal' },
    },
  },
  pump2: {
    operation: { properties: { state: 'standby' } },
    hydraulics: { properties: { speed: 0 } },
    electrical: { properties: { power: 0 } },
    condition: {
      properties: { vibration: 0, bearingTemperature: 24, vibrationLevel: 'normal', temperatureLevel: 'normal' },
    },
  },
  outlet: { hydraulics: { properties: { pressure: 5.0, flow: 62, flowAvg1min: 60 } } },
  cabinet: { control: { properties: { setpoint: 5.0, mode: 'auto' } } },
};

/** Типові оновлення, як їх надсилає Ditto: одна змінена властивість одного двійника */
const UPDATES: (() => Thing)[] = [
  () => change('pump1', 'condition', 'vibration', 1.4 + Math.random() * 0.3),
  () => change('pump1', 'hydraulics', 'speed', 2600 + Math.random() * 100),
  () => change('pump1', 'electrical', 'power', 8 + Math.random()),
  () => change('outlet', 'hydraulics', 'pressure', 4.95 + Math.random() * 0.1),
  () => change('outlet', 'hydraulics', 'flow', 55 + Math.random() * 10),
  () => change('inlet', 'hydraulics', 'pressure', 2 + Math.random() * 0.2),
];

function change(name: ThingName, feature: string, property: string, value: number): Thing {
  return { thingId: `${NAMESPACE}:${name}`, features: { [feature]: { properties: { [property]: value } } } };
}

export async function runBenchmark(
  twins: TwinSource,
  view: StationScene,
  output: HTMLElement,
): Promise<BenchmarkResult[]> {
  for (const [name, features] of Object.entries(INITIAL)) {
    twins.applyChange({ thingId: `${NAMESPACE}:${name}`, features });
  }

  const info = view.renderer.info.render;
  output.hidden = false;
  const results: BenchmarkResult[] = [];

  for (const rate of RATES) {
    for (let attempt = 1; ; attempt++) {
      await visible();
      const note = attempt > 1 ? ' (повтор: вкладку було приховано, не перемикайтесь)' : '';
      output.innerHTML = `${table(results)}<p>Вимірювання: ${rate} оновлень/с…${note}</p>`;
      const result = await measure(twins, view, rate);
      if (result || attempt === MAX_ATTEMPTS) {
        results.push(
          result ?? {
            rate,
            actualRate: 0,
            fps: 0,
            fpsLow1: 0,
            frameP95Ms: 0,
            updateMs: 0,
            updateLoad: 0,
            valid: false,
          },
        );
        break;
      }
    }
  }

  const scene =
    `Сцена: ${info.calls} викликів малювання, ${info.triangles} трикутників на кадр; ` +
    `екран ${view.renderer.domElement.width}×${view.renderer.domElement.height} px`;
  output.innerHTML = `${table(results)}<p>${scene}</p>`;
  console.log(scene);
  console.table(results);
  console.log(markdown(results));
  return results;
}

/** Виміряти один рівень; null — вимірювання хибне (сторінку приховано або кадри зупинялись) */
async function measure(twins: TwinSource, view: StationScene, rate: number): Promise<BenchmarkResult | null> {
  const frames: number[] = [];
  let measuring = false;
  let interrupted = false;
  let lastFrame = 0;
  const onHidden = (): void => {
    if (document.hidden) interrupted = true;
  };
  document.addEventListener('visibilitychange', onHidden);
  const stopFrames = view.onFrame((dt) => {
    const now = performance.now();
    if (measuring && lastFrame > 0 && now - lastFrame > MAX_FRAME_GAP_MS) interrupted = true;
    lastFrame = now;
    if (measuring) frames.push(dt * 1000);
  });

  let sent = 0;
  let measuredUpdates = 0;
  let updateTime = 0;
  const started = performance.now();
  const generator = setInterval(() => {
    const due = Math.floor((rate * (performance.now() - started)) / 1000);
    for (; sent < due; sent++) {
      const update = UPDATES[sent % UPDATES.length]!();
      const t0 = performance.now();
      twins.applyChange(update);
      const elapsed = performance.now() - t0;
      if (measuring) {
        updateTime += elapsed;
        measuredUpdates++;
      }
    }
  }, TICK_MS);

  await sleep(WARMUP_S * 1000);
  measuring = true;
  const measureStart = performance.now();
  await sleep(MEASURE_S * 1000);
  measuring = false;
  const measuredMs = performance.now() - measureStart;
  clearInterval(generator);
  stopFrames();
  document.removeEventListener('visibilitychange', onHidden);
  // Кадри мали йти до кінця вимірювання (без цього не помітити зупинку в останні секунди)
  if (interrupted || frames.length === 0 || performance.now() - lastFrame > MAX_FRAME_GAP_MS) return null;

  const sorted = [...frames].sort((a, b) => a - b);
  const percentile = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  const p99 = percentile(0.99);

  return {
    rate,
    actualRate: round((measuredUpdates / measuredMs) * 1000, 0),
    fps: round((frames.length / measuredMs) * 1000, 1),
    fpsLow1: round(1000 / p99, 1),
    frameP95Ms: round(percentile(0.95), 1),
    updateMs: measuredUpdates === 0 ? 0 : round(updateTime / measuredUpdates, 3),
    updateLoad: round((updateTime / measuredMs) * 100, 1),
    valid: true,
  };
}

/** Дочекатися, поки вкладка стане видимою */
function visible(): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    document.addEventListener('visibilitychange', function onChange() {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', onChange);
      resolve();
    });
  });
}

function table(results: BenchmarkResult[]): string {
  const rows = results
    .map((r) =>
      r.valid
        ? `<tr><td>${r.rate}</td><td>${r.actualRate}</td><td>${r.fps}</td><td>${r.fpsLow1}</td>
          <td>${r.frameP95Ms}</td><td>${r.updateMs}</td><td>${r.updateLoad} %</td></tr>`
        : `<tr><td>${r.rate}</td><td colspan="6">не виміряно: сторінку було приховано</td></tr>`,
    )
    .join('');
  return `<h2>Продуктивність візуалізації</h2>
    <table><tr><th>Оновлень/с</th><th>Фактично</th><th>FPS</th><th>FPS 1% low</th>
    <th>Кадр p95, мс</th><th>Обробка оновлення, мс</th><th>Час на оновлення</th></tr>${rows}</table>`;
}

/** Таблиця для звіту у форматі Markdown */
function markdown(results: BenchmarkResult[]): string {
  const header =
    '| Оновлень/с | Фактично | FPS | FPS 1% low | Кадр p95, мс | Обробка оновлення, мс | Час на оновлення, % |\n|---|---|---|---|---|---|---|';
  const rows = results
    .filter((r) => r.valid)
    .map(
      (r) =>
        `| ${r.rate} | ${r.actualRate} | ${r.fps} | ${r.fpsLow1} | ${r.frameP95Ms} | ${r.updateMs} | ${r.updateLoad} |`,
    );
  return [header, ...rows].join('\n');
}

function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
