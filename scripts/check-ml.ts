/**
 * Перевірка TypeScript-реалізації ML-моделі (src/ml) на тому самому наборі даних, що й у Python.
 *
 * 1. Контрольні приклади з model.json: оцінки мають збігатися з scikit-learn.
 * 2. Увесь dataset.csv проганяється через AnomalyDetector кадр за кадром (як у реальному часі);
 *    метрики на тестовій частині (останні 30 % вікон) мають збігтися з рядком
 *    «One-Class SVM + 3 вікна поспіль» з ml/train.py.
 *
 * Запуск: pnpm ml:check
 */
import { readFileSync } from 'node:fs';
import { AnomalyDetector } from '../src/ml/detector.ts';
import { AnomalyModel } from '../src/ml/model.ts';
import type { SensorValue } from '../src/shared/telemetry.ts';
import type { Frame } from '../src/sync/resampler.ts';

const MODEL_FILE = 'ml/model.json';
const DATASET = 'ml/data/dataset.csv';
const TRAIN_SHARE = 0.7;

const model = AnomalyModel.load(MODEL_FILE);
console.log(`Модель: ${model.name}, вікно ${model.window} с, поріг ${model.threshold.toFixed(4)}`);
console.log(`Контрольні приклади: найбільша розбіжність з Python ${model.selfCheck().toExponential(2)}`);

const [header, ...lines] = readFileSync(DATASET, 'utf8').trim().split('\n');
const columns = header!.split(',');
const labelIndex = columns.indexOf('label');

const detector = new AnomalyDetector(model);
const predicted: number[] = [];
const frameLabels: string[] = [];
const started = performance.now();

for (const line of lines) {
  const cells = line.split(',');
  const values: Frame['values'] = {};
  columns.forEach((column, i) => {
    if (column === 'time' || column === 'sim_hour' || column === 'label') return;
    const raw = cells[i]!;
    const number = Number(raw);
    const value: SensorValue = raw !== '' && !Number.isNaN(number) ? number : raw;
    values[column] = { value, quality: 'measured', measuredAt: 0 };
  });
  frameLabels.push(cells[labelIndex]!);
  const result = detector.process({ time: 0, values });
  if (result) predicted.push(result.anomaly ? 1 : 0);
}
const elapsed = performance.now() - started;

// Мітка вікна: аномалія, якщо в нього потрапив хоч один аномальний кадр (як у ml/features.py)
const windowLabels = frameLabels.slice(model.window - 1).map((_, i) =>
  frameLabels.slice(i, i + model.window).some((label) => label !== 'normal') ? 1 : 0,
);

const cut = Math.floor(predicted.length * TRAIN_SHARE);
let tp = 0;
let fp = 0;
let fn = 0;
for (let i = cut; i < predicted.length; i++) {
  if (predicted[i] && windowLabels[i]) tp++;
  else if (predicted[i]) fp++;
  else if (windowLabels[i]) fn++;
}
const precision = tp / (tp + fp);
const recall = tp / (tp + fn);
console.log(`\nТестова частина (${predicted.length - cut} вікон), з підтвердженням ${model.confirmWindows} вікна поспіль:`);
console.log(`Precision ${precision.toFixed(3)}  Recall ${recall.toFixed(3)}  F1 ${((2 * precision * recall) / (precision + recall)).toFixed(3)}`);
console.log(`Оброблено ${lines.length} кадрів за ${(elapsed / 1000).toFixed(1)} с (${((elapsed / lines.length) * 1000).toFixed(1)} мкс на кадр)`);
