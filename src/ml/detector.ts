/**
 * Виявлення аномалій у реальному часі (КП 6): кожен новий кадр 1 Гц додається у ковзне вікно,
 * вікно оцінюється ML-моделлю, а подія «аномалія» формується, коли оцінка перевищує поріг
 * у confirmWindows вікнах поспіль (так само, як при оцінюванні моделі в ml/train.py).
 */
import type { Frame } from '../sync/resampler.ts';
import { FeatureWindow, frameValues } from './features.ts';
import type { AnomalyModel } from './model.ts';

/** Порядок ознак, який очікує цей код (має збігатися з FEATURES у ml/features.py) */
const EXPECTED_FEATURES = [
  'p_in_mean', 'sp_err_mean', 'sp_err_std', 'flow_mean', 'flow_std', 'flow_unchanged',
  'speed_mean', 'power_mean', 'vib_mean', 'vib_std', 'temp_mean', 'faults_max', 'dry_run_max', 'is_night',
];

/** Назви ознак для пояснення оператору і елемент станції, до якого ознака належить */
const FEATURE_INFO: Record<string, { title: string; component: string }> = {
  p_in_mean: { title: 'тиск на вході', component: 'inlet' },
  sp_err_mean: { title: 'відхилення тиску на виході від уставки', component: 'outlet' },
  sp_err_std: { title: 'коливання тиску на виході', component: 'outlet' },
  flow_mean: { title: 'витрата', component: 'outlet' },
  flow_std: { title: 'коливання витрати', component: 'outlet' },
  flow_unchanged: { title: 'незмінні покази витратоміра', component: 'outlet' },
  speed_mean: { title: 'оберти насоса', component: 'pump' },
  power_mean: { title: 'потужність насоса', component: 'pump' },
  vib_mean: { title: 'вібрація насоса', component: 'pump' },
  vib_std: { title: 'коливання вібрації', component: 'pump' },
  temp_mean: { title: 'температура підшипника', component: 'pump' },
  faults_max: { title: 'аварійна зупинка насоса', component: 'pump' },
  dry_run_max: { title: 'захист від сухого ходу', component: 'inlet' },
  is_night: { title: 'нічний режим', component: 'cabinet' },
};

export interface DetectionResult {
  /** Оцінка аномальності поточного вікна */
  score: number;
  /** Подія «аномалія» активна (поріг перевищено у confirmWindows вікнах поспіль) */
  anomaly: boolean;
  /** Ознака, що найбільше відхиляється від норми, і пояснення для оператора */
  feature: string;
  component: string;
  reason: string;
}

export class AnomalyDetector {
  private readonly window: FeatureWindow;
  private above = 0;

  constructor(private readonly model: AnomalyModel) {
    if (model.features.join() !== EXPECTED_FEATURES.join()) {
      throw new Error(`Ознаки моделі (${model.features.join(', ')}) не збігаються з features.ts`);
    }
    this.window = new FeatureWindow(model.window);
  }

  /** Обробити кадр; null — вікно ще не заповнене або в кадрі бракує значень */
  process(frame: Frame): DetectionResult | null {
    const values = frameValues(frame);
    if (!values) return null;
    const features = this.window.push(values);
    if (!features) return null;
    return this.evaluate(features);
  }

  /** Почати вікно заново (наприклад, після перерви в даних) */
  reset(): void {
    this.window.reset();
    this.above = 0;
  }

  /** Оцінити готовий вектор ознак (також для перевірки на наборі даних) */
  evaluate(features: number[]): DetectionResult {
    const score = this.model.score(features);
    this.above = score > this.model.threshold ? this.above + 1 : 0;

    // Пояснення: ознака з найбільшим відхиленням від норми у стандартних відхиленнях
    const z = this.model.normalize(features);
    let top = 0;
    for (let i = 1; i < z.length; i++) if (Math.abs(z[i]!) > Math.abs(z[top]!)) top = i;
    const feature = EXPECTED_FEATURES[top]!;
    const info = FEATURE_INFO[feature]!;
    const direction = z[top]! > 0 ? 'вище' : 'нижче';
    const deviation = Math.abs(z[top]!);
    // Ознаки з малим розкидом у нормі (наприклад, коливання вібрації) дають десятки σ — це просто «значно»
    const amount = deviation > 10 ? `значно ${direction} норми` : `${direction} норми на ${deviation.toFixed(1)}σ`;

    return {
      score,
      anomaly: this.above >= this.model.confirmWindows,
      feature,
      component: info.component,
      reason: `${info.title}: ${amount}`,
    };
  }
}
