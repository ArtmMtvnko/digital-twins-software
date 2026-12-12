/**
 * Ознаки ковзного вікна для ML-моделі — точна копія ml/features.py.
 * Будь-яка зміна ознак у Python має бути повторена тут (перевірка: pnpm ml:check).
 */
import type { Frame } from '../sync/resampler.ts';

/** Величини одного кадру, з яких рахуються ознаки вікна */
interface FrameValues {
  pIn: number;
  spErr: number;
  flow: number;
  speed: number;
  power: number;
  vib: number;
  temp: number;
  faults: number;
  dryRun: number;
  isNight: number;
}

/** Величини кадру або null, якщо якогось значення в кадрі немає */
export function frameValues(frame: Frame): FrameValues | null {
  const num = (id: string): number | null => {
    const value = frame.values[id]?.value;
    if (typeof value === 'number') return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return null;
  };
  const text = (id: string): string | null => {
    const value = frame.values[id]?.value;
    return typeof value === 'string' ? value : null;
  };

  const values = {
    pIn: num('inlet.pressure'),
    pOut: num('outlet.pressure'),
    setpoint: num('cabinet.setpoint'),
    flow: num('outlet.flow'),
    speed1: num('pump1.speed'),
    speed2: num('pump2.speed'),
    power1: num('pump1.power'),
    power2: num('pump2.power'),
    vib1: num('pump1.vibration'),
    vib2: num('pump2.vibration'),
    temp1: num('pump1.bearing_temperature'),
    temp2: num('pump2.bearing_temperature'),
    dryRun: num('inlet.dry_run'),
    state1: text('pump1.state'),
    state2: text('pump2.state'),
    mode: text('cabinet.mode'),
  };
  if (Object.values(values).some((value) => value === null)) return null;
  const v = values as { [K in keyof typeof values]: NonNullable<(typeof values)[K]> };

  return {
    pIn: v.pIn,
    spErr: v.pOut - v.setpoint,
    flow: v.flow,
    speed: v.speed1 + v.speed2,
    power: v.power1 + v.power2,
    vib: v.vib1 + v.vib2,
    temp: Math.max(v.temp1, v.temp2),
    faults: Number(v.state1 === 'fault') + Number(v.state2 === 'fault'),
    dryRun: v.dryRun,
    isNight: Number(v.mode === 'night'),
  };
}

/** Ковзне вікно кадрів, що повертає ознаки в порядку FEATURES з ml/features.py */
export class FeatureWindow {
  /** window + 1 кадр: для частки незмінних показів витрати потрібен ще кадр перед вікном */
  private frames: FrameValues[] = [];

  constructor(private readonly window: number) {}

  /** Додати кадр; повертає ознаки, коли вікно заповнене, інакше null */
  push(frame: FrameValues): number[] | null {
    this.frames.push(frame);
    if (this.frames.length > this.window + 1) this.frames.shift();
    if (this.frames.length < this.window) return null;

    const w = this.frames.slice(-this.window);
    const column = (key: keyof FrameValues) => w.map((f) => f[key]);
    // diff першого кадру вікна береться відносно кадру перед вікном (як pandas .diff())
    const flows = this.frames.map((f) => f.flow);
    const offset = flows.length - this.window;
    let unchanged = 0;
    for (let i = offset; i < flows.length; i++) if (i > 0 && flows[i] === flows[i - 1]) unchanged++;

    return [
      mean(column('pIn')),
      mean(column('spErr')),
      std(column('spErr')),
      mean(column('flow')),
      std(column('flow')),
      unchanged / this.window,
      mean(column('speed')),
      mean(column('power')),
      mean(column('vib')),
      std(column('vib')),
      mean(column('temp')),
      Math.max(...column('faults')),
      Math.max(...column('dryRun')),
      w.at(-1)!.isNight,
    ];
  }

  reset(): void {
    this.frames = [];
  }
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Стандартне відхилення генеральної сукупності (ddof = 0), як у ml/features.py */
function std(values: number[]): number {
  const m = mean(values);
  return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / values.length);
}
