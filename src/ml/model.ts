/**
 * Навчена модель виявлення аномалій (КП 6), експортована з ml/train.py у ml/model.json.
 *
 * Оцінка аномальності рахується так само, як у scikit-learn (score_samples з протилежним знаком):
 * - One-Class SVM: −Σ αᵢ · exp(−γ · ‖svᵢ − x‖²) по опорних векторах;
 * - Isolation Forest: 2^(−E[h(x)] / c(n)), де h — глибина ізоляції в кожному дереві.
 * Ознаки перед оцінкою нормалізуються параметрами StandardScaler з навчання.
 */
import { readFileSync } from 'node:fs';

interface OneClassSvmParams {
  type: 'one-class-svm';
  gamma: number;
  supportVectors: number[][];
  dualCoef: number[];
}

interface IsolationTree {
  feature: number[];
  threshold: number[];
  left: number[];
  right: number[];
  samples: number[];
}

interface IsolationForestParams {
  type: 'isolation-forest';
  maxSamples: number;
  trees: IsolationTree[];
}

export interface ModelFile {
  name: string;
  window: number;
  features: string[];
  scaler: { mean: number[]; scale: number[] };
  threshold: number;
  confirmWindows: number;
  model: OneClassSvmParams | IsolationForestParams;
  /** Контрольні приклади з Python: ознаки й очікувана оцінка */
  check: { features: number[]; score: number }[];
}

export class AnomalyModel {
  readonly name: string;
  readonly features: string[];
  readonly window: number;
  readonly threshold: number;
  readonly confirmWindows: number;
  private readonly file: ModelFile;

  constructor(file: ModelFile) {
    this.file = file;
    this.name = file.name;
    this.features = file.features;
    this.window = file.window;
    this.threshold = file.threshold;
    this.confirmWindows = file.confirmWindows;
  }

  static load(path: string): AnomalyModel {
    return new AnomalyModel(JSON.parse(readFileSync(path, 'utf8')) as ModelFile);
  }

  /** Нормалізовані ознаки (z-оцінки): на скільки стандартних відхилень ознака відходить від норми */
  normalize(features: number[]): number[] {
    const { mean, scale } = this.file.scaler;
    return features.map((value, i) => (value - mean[i]!) / scale[i]!);
  }

  /** Оцінка аномальності вікна: чим більше, тим аномальніше; аномалія — якщо більше за threshold */
  score(features: number[]): number {
    const x = this.normalize(features);
    const model = this.file.model;
    return model.type === 'one-class-svm' ? oneClassSvmScore(model, x) : isolationForestScore(model, x);
  }

  /** Перевірка на контрольних прикладах з Python: найбільша розбіжність оцінок */
  selfCheck(): number {
    return Math.max(...this.file.check.map((example) => Math.abs(this.score(example.features) - example.score)));
  }
}

function oneClassSvmScore({ gamma, supportVectors, dualCoef }: OneClassSvmParams, x: number[]): number {
  let sum = 0;
  for (let i = 0; i < supportVectors.length; i++) {
    const sv = supportVectors[i]!;
    let distance = 0;
    for (let j = 0; j < x.length; j++) distance += (sv[j]! - x[j]!) ** 2;
    sum += dualCoef[i]! * Math.exp(-gamma * distance);
  }
  return -sum;
}

/** Середня довжина шляху невдалого пошуку в двійковому дереві з n вузлами (нормувальний множник) */
function averagePathLength(n: number): number {
  if (n <= 1) return 0;
  if (n === 2) return 1;
  return 2 * (Math.log(n - 1) + 0.5772156649) - (2 * (n - 1)) / n;
}

function isolationForestScore({ maxSamples, trees }: IsolationForestParams, x: number[]): number {
  let totalDepth = 0;
  for (const tree of trees) {
    let node = 0;
    let depth = 0;
    while (tree.left[node] !== -1) {
      node = x[tree.feature[node]!]! <= tree.threshold[node]! ? tree.left[node]! : tree.right[node]!;
      depth++;
    }
    totalDepth += depth + averagePathLength(tree.samples[node]!);
  }
  return 2 ** (-(totalDepth / trees.length) / averagePathLength(maxSamples));
}
