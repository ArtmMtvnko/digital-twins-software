/**
 * Прогноз вібрації насоса й часу до аварійного порогу (КП 6, предиктивне обслуговування).
 * Той самий метод, що перевірено в ml/forecast.py:
 *
 *   вібрація = a + b · (n / n₀)² + c · t
 *
 * (n / n₀)² враховує, що вібрація росте з квадратом обертів (добові коливання навантаження),
 * c · t — повільний тренд зносу підшипника. Прогноз будується для вібрації, приведеної до
 * номінальних обертів (найгірший випадок): v₀(t) = a + b + c · t.
 * Регресія стійка до аномалій: точки, чий залишок відходить від медіани більше ніж на 3 стійких СКВ
 * (1,4826·MAD), відкидаються, і МНК повторюється (двічі). Мітки аномалій не потрібні.
 */

export const FORECAST = {
  nominalSpeed: 2900,
  criticalVibration: 7.1,
  /** Вікно історії для регресії, хв */
  fitMinutes: 20,
  /** Горизонт прогнозної кривої, хв */
  horizonMinutes: 30,
  /** Мінімум точок (10-секундних інтервалів роботи насоса) для прогнозу */
  minPoints: 60,
  trimSigmas: 3,
  z95: 1.96,
} as const;

/** Точка історії: час (хв відносно «зараз», ≤ 0), середня вібрація й оберти за 10 с */
export interface Sample {
  minute: number;
  vibration: number;
  speed: number;
}

interface Fit {
  coef: [number, number, number];
  /** (XᵀX)⁻¹ — для дисперсії прогнозу */
  inverse: number[][];
  sigma: number;
}

export interface Forecast {
  /** Тренд зносу, мм/с за годину */
  trendPerHour: number;
  /** СКВ залишків регресії, мм/с */
  sigma: number;
  /** Історія, приведена до номінальних обертів: [хв, мм/с] (лише точки, що увійшли в регресію) */
  history: [number, number][];
  /** Прогноз: [хв, середнє, нижня межа 95 %, верхня межа 95 %] */
  forecast: [number, number, number, number][];
  /** Хвилин до аварійного порогу та межі за 95 % інтервалом тренду; null — тренду зростання немає */
  timeToCritical: { minutes: number; low: number; high: number | null } | null;
}

export function forecastVibration(samples: Sample[]): Forecast | null {
  const running = samples.filter((s) => s.speed > 0);
  if (running.length < FORECAST.minPoints) return null;

  const X = running.map((s) => [1, (s.speed / FORECAST.nominalSpeed) ** 2, s.minute]);
  const y = running.map((s) => s.vibration);

  // Наближення → відкидаємо викиди (аномалії) за MAD → ще раз → остаточна регресія
  let keep = y.map(() => true);
  for (let pass = 0; pass < 2; pass++) {
    const model = ols(X.filter((_, i) => keep[i]), y.filter((_, i) => keep[i]));
    if (!model) return null;
    keep = robustKeep(X, y, model.coef, keep);
  }
  const model = ols(X.filter((_, i) => keep[i]), y.filter((_, i) => keep[i]));
  if (!model) return null;

  const [a, b, c] = model.coef;
  const history = running
    .filter((_, i) => keep[i])
    .map((s): [number, number] => [round(s.minute), round(s.vibration + b * (1 - (s.speed / FORECAST.nominalSpeed) ** 2))]);

  const forecast: Forecast['forecast'] = [];
  for (let minute = 0; minute <= FORECAST.horizonMinutes; minute += 0.5) {
    const x0 = [1, 1, minute];
    const mean = a + b + c * minute;
    const halfWidth = FORECAST.z95 * Math.sqrt(model.sigma ** 2 * (1 + quadratic(model.inverse, x0)));
    forecast.push([minute, round(mean), round(mean - halfWidth), round(mean + halfWidth)]);
  }

  return { trendPerHour: round(c * 60), sigma: round(model.sigma), history, forecast, timeToCritical: timeToCritical(model) };
}

/** Час до порогу: (поріг − a − b) / c; межі — за 95 % інтервалом нахилу c */
function timeToCritical({ coef: [a, b, c], inverse, sigma }: Fit): Forecast['timeToCritical'] {
  if (c <= 0) return null;
  const remaining = FORECAST.criticalVibration - a - b;
  const seSlope = sigma * Math.sqrt(inverse[2]![2]!);
  const at = (slope: number) => Math.max(remaining / slope, 0);
  const lowSlope = c - FORECAST.z95 * seSlope;
  return {
    minutes: round(at(c)),
    low: round(at(c + FORECAST.z95 * seSlope)),
    high: lowSlope > 0 ? round(at(lowSlope)) : null, // null — верхня межа необмежена (тренд може бути нульовим)
  };
}

/** МНК через нормальні рівняння (3 коефіцієнти) */
function ols(X: number[][], y: number[]): Fit | null {
  const n = y.length;
  if (n <= 3) return null;
  const xtx = [0, 1, 2].map((i) => [0, 1, 2].map((j) => X.reduce((sum, row) => sum + row[i]! * row[j]!, 0)));
  const xty = [0, 1, 2].map((i) => X.reduce((sum, row, k) => sum + row[i]! * y[k]!, 0));
  const inverse = invert3(xtx);
  if (!inverse) return null; // насос весь час на однакових обертах — вплив обертів не визначити
  const coef = inverse.map((row) => row.reduce((sum, v, j) => sum + v * xty[j]!, 0)) as [number, number, number];

  const residuals = X.map((row, k) => y[k]! - predictRow(coef, row));
  const sigma = Math.sqrt(residuals.reduce((sum, r) => sum + r * r, 0) / (n - 3));
  return { coef, inverse, sigma };
}

function predictRow(coef: [number, number, number], row: number[]): number {
  return coef[0] + coef[1] * row[1]! + coef[2] * row[2]!;
}

/** Які точки залишити: залишок у межах 3 стійких СКВ (1,4826·MAD) від медіани залишків */
function robustKeep(X: number[][], y: number[], coef: [number, number, number], keep: boolean[]): boolean[] {
  const residuals = X.map((row, k) => y[k]! - predictRow(coef, row));
  const center = median(residuals.filter((_, i) => keep[i]));
  const deviation = residuals.map((r) => Math.abs(r - center));
  const robustSigma = 1.4826 * median(deviation.filter((_, i) => keep[i]));
  return deviation.map((d) => d <= FORECAST.trimSigmas * Math.max(robustSigma, 1e-6));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function invert3(m: number[][]): number[][] | null {
  const [[a, b, c], [d, e, f], [g, h, i]] = m as [[number, number, number], [number, number, number], [number, number, number]];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-12) return null;
  return [
    [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
}

/** xᵀ · M · x */
function quadratic(m: number[][], x: number[]): number {
  return x.reduce((sum, xi, i) => sum + xi * m[i]!.reduce((s, v, j) => s + v * x[j]!, 0), 0);
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
