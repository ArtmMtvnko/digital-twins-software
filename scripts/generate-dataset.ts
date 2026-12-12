/**
 * Генерує навчальний набір даних для ML-моделі (КП 6): ml/data/dataset.csv.
 *
 * Запускає той самий емулятор станції, що й `pnpm dev`, але офлайн і на максимальній швидкості:
 * без MQTT і без бази, з віртуальним годинником. Вимірювання проходять ту саму попередню обробку,
 * що й у сервісі синхронізації (валідація → фільтр викидів → ресемплінг до кадрів 1 Гц),
 * тож модель навчається саме на тих кадрах, які бачитиме в реальному часі.
 *
 * Кожен рядок CSV — один кадр (1 с реального часу = 1 хв симульованого) з міткою:
 * normal або ідентифікатор активної аномалії. Аномалії запускаються автоматично, як у емуляторі.
 *
 * Запуск: pnpm dataset [симульованих діб, за замовчуванням 30]
 */
import { createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { config } from '../src/config.ts';
import { AnomalyScheduler } from '../src/emulator/anomalies.ts';
import { createSensors, measure } from '../src/emulator/sensors.ts';
import { Station } from '../src/emulator/station.ts';
import type { SensorValue } from '../src/shared/telemetry.ts';
import { OutlierFilter } from '../src/sync/outlier-filter.ts';
import { Resampler, type Frame } from '../src/sync/resampler.ts';
import { SIGNALS } from '../src/sync/signals.ts';
import { validateValue } from '../src/sync/validation.ts';

const SIM_DAYS = Number(process.argv[2] ?? 30);
const OUTPUT_DIR = 'ml/data';
const OUTPUT_FILE = `${OUTPUT_DIR}/dataset.csv`;

/** Планова заміна підшипників раз на 2 доби, щоб знос не накопичувався безмежно */
const MAINTENANCE_INTERVAL_S = 48 * 3600;

const TICK_MS = config.tickMs;
const SIM_SECONDS_PER_TICK = (TICK_MS / 1000) * config.timeScale;
const TICKS_PER_PERIOD = { fast: 1, normal: 1000 / TICK_MS, slow: 10_000 / TICK_MS };
const totalTicks = Math.round((SIM_DAYS * 24 * 3600) / SIM_SECONDS_PER_TICK);

const station = new Station(config.startHour);
const anomalyCounts = new Map<string, number>();
const anomalies = new AnomalyScheduler(station, (message) => {
  if (message.startsWith('Почалося')) {
    const id = anomalies.activeId ?? '?';
    anomalyCounts.set(id, (anomalyCounts.get(id) ?? 0) + 1);
  }
});
const sensors = createSensors(station);
const outlierFilter = new OutlierFilter();

await mkdir(OUTPUT_DIR, { recursive: true });
const out = createWriteStream(OUTPUT_FILE);
const columns = SIGNALS.map((signal) => signal.id);
out.write(['time', 'sim_hour', ...columns, 'label'].join(',') + '\n');

/** Мітка й симульована година для кожної секунди віртуального часу (кадр закривається із запізненням) */
const secondInfo = new Map<number, { label: string; simHour: number }>();
const rowsByLabel = new Map<string, number>();

const resampler = new Resampler((frame: Frame) => {
  const second = frame.time / 1000;
  const info = secondInfo.get(second);
  secondInfo.delete(second);
  if (!info) return;

  const values = columns.map((id) => csvValue(frame.values[id]?.value ?? null));
  out.write([new Date(frame.time).toISOString(), info.simHour.toFixed(3), ...values, info.label].join(',') + '\n');
  rowsByLabel.set(info.label, (rowsByLabel.get(info.label) ?? 0) + 1);
});

function csvValue(value: SensorValue | null): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}

/** Одне вимірювання проходить ту саму обробку, що й у сервісі синхронізації */
function ingest(sensorId: string, value: SensorValue, measuredAt: number): void {
  const check = validateValue(sensorId, value);
  if (!check.ok) return;
  let clean = value;
  if (check.signal.kind === 'continuous' && typeof value === 'number') {
    clean = outlierFilter.apply(check.signal, value).value;
  }
  resampler.add(sensorId, clean, measuredAt);
}

const started = performance.now();
let virtualMs = Date.UTC(2026, 0, 1);
const lastEventValues = new Map<string, SensorValue>();
let nextMaintenance = station.time + MAINTENANCE_INTERVAL_S;

for (let tick = 0; tick < totalTicks; tick++) {
  station.step(SIM_SECONDS_PER_TICK);
  anomalies.step(SIM_SECONDS_PER_TICK);

  if (station.time >= nextMaintenance && anomalies.activeId === null) {
    for (const pump of station.pumps) pump.wear = 0;
    nextMaintenance += MAINTENANCE_INTERVAL_S;
  }

  const second = Math.floor(virtualMs / 1000);
  if (!secondInfo.has(second)) {
    secondInfo.set(second, { label: anomalies.activeId ?? 'normal', simHour: station.hourOfDay });
  }

  for (const sensor of sensors) {
    if (sensor.frequency === 'event') {
      const value = measure(sensor);
      if (lastEventValues.get(sensor.id) === value) continue;
      lastEventValues.set(sensor.id, value);
      ingest(sensor.id, value, virtualMs);
    } else if (tick % TICKS_PER_PERIOD[sensor.frequency] === 0) {
      ingest(sensor.id, measure(sensor), virtualMs);
    }
  }

  virtualMs += TICK_MS;
  if (tick % TICKS_PER_PERIOD.normal === 0) resampler.advanceTo(virtualMs - config.sync.reorderDelayMs);

  if (tick % 1_000_000 === 0 && tick > 0) {
    console.log(`  … ${((tick / totalTicks) * 100).toFixed(0)} %`);
  }
}

resampler.advanceTo(virtualMs);
await new Promise<void>((resolve) => out.end(resolve));

const rows = [...rowsByLabel.values()].reduce((a, b) => a + b, 0);
const normalRows = rowsByLabel.get('normal') ?? 0;
const size = (await stat(OUTPUT_FILE)).size / 1024 / 1024;

console.log(`\nЗгенеровано ${SIM_DAYS} симульованих діб за ${((performance.now() - started) / 1000).toFixed(1)} с`);
console.log(`Файл ${OUTPUT_FILE}: ${rows} рядків, ${size.toFixed(1)} МБ`);
console.log(`Норма: ${normalRows} рядків (${((normalRows / rows) * 100).toFixed(1)} %), аномалії: ${rows - normalRows} (${(((rows - normalRows) / rows) * 100).toFixed(1)} %)\n`);
console.log('Тип аномалії   випадків   рядків');
for (const [label, count] of [...rowsByLabel].sort((a, b) => b[1] - a[1])) {
  if (label === 'normal') continue;
  console.log(`${label.padEnd(14)} ${String(anomalyCounts.get(label) ?? 0).padStart(8)} ${String(count).padStart(8)}`);
}
