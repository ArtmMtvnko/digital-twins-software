import { config } from '../config.js';
import type { Pump } from './pump.js';
import { pickRandom } from './random.js';
import { spikeSize } from './sensors.js';
import type { Station } from './station.js';

/** Відхилення, яке на деякий час змінює поведінку станції. */
interface Anomaly {
  /** Ідентифікатор для ручного запуску (pnpm anomaly <id>) */
  id: string;
  name: string;
  durationHours: number;
  start(station: Station): void;
  end(station: Station): void;
}

/**
 * Підвищена вібрація насоса, що працює в момент початку аномалії: до його зносу додається
 * extraWear (мм/с). Після завершення знос того самого насоса повертається назад.
 */
function wearAnomaly(id: string, name: string, extraWear: number): Anomaly {
  let affected: Pump | null = null;
  return {
    id,
    name,
    durationHours: 1,
    start(station) {
      affected = station.pumps.find((pump) => pump.state === 'running') ?? null;
      if (affected) affected.wear += extraWear;
    },
    end() {
      if (affected) affected.wear = Math.max(0, affected.wear - extraWear);
      affected = null;
    },
  };
}

/**
 * Несправність датчика: на час аномалії його показ спотворюється функцією, яку створює makeFault.
 * Фізичний процес іде як звичайно, тож порогові правила її не помічають — лише невідповідність
 * між сигналами (завдання для ML-моделі, КП 6).
 */
function sensorFault(
  id: string,
  name: string,
  sensorId: string,
  makeFault: (station: Station) => (measured: number) => number,
): Anomaly {
  return {
    id,
    name,
    durationHours: 1,
    start(station) {
      station.sensorFaults.set(sensorId, makeFault(station));
    },
    end(station) {
      station.sensorFaults.delete(sensorId);
    },
  };
}

const SPIKE_PROBABILITY = 0.3;
const DRIFT_BAR_PER_HOUR = 1.5;

const ANOMALIES: Anomaly[] = [
  {
    id: 'fault',
    name: 'Аварія робочого насоса',
    durationHours: 1,
    start(station) {
      const runningPump = station.pumps.find((pump) => pump.state === 'running');
      if (runningPump) runningPump.state = 'fault';
    },
    end(station) {
      // Насос відремонтували — він повертається в резерв
      for (const pump of station.pumps) {
        if (pump.state === 'fault') pump.state = 'standby';
      }
    },
  },
  {
    id: 'dryrun',
    name: 'Сухий хід: зник тиск у міському водогоні',
    durationHours: 0.5,
    start(station) {
      station.inletPressureOverride = 0.3;
    },
    end(station) {
      station.inletPressureOverride = null;
    },
  },
  {
    id: 'leak',
    name: 'Витік у мережі кварталу',
    durationHours: 4,
    start(station) {
      station.leakFlow = 8;
    },
    end(station) {
      station.leakFlow = 0;
    },
  },
  wearAnomaly('vibration', 'Підвищена вібрація робочого насоса (знос підшипника)', 3.5), // вище порогу попередження 4,5 мм/с
  wearAnomaly('bearing', 'Критична вібрація робочого насоса (руйнування підшипника)', 6.5), // вище аварійного порогу 7,1 мм/с

  // Несправності датчиків
  sensorFault('spikes', 'Стрибки показів датчика тиску на виході', 'outlet.pressure', () => (measured) =>
    Math.random() < SPIKE_PROBABILITY ? measured + spikeSize([0, 10]) : measured,
  ),
  sensorFault('drift', 'Дрейф датчика тиску на виході', 'outlet.pressure', (station) => {
    const startedAt = station.time;
    return (measured) => measured + (DRIFT_BAR_PER_HOUR * (station.time - startedAt)) / 3600;
  }),
  sensorFault('stuck', 'Зависання витратоміра (показ не змінюється)', 'outlet.flow', () => {
    let frozen: number | null = null;
    return (measured) => (frozen ??= measured);
  }),
];

/** Ідентифікатори аномалій для ручного запуску */
export const ANOMALY_IDS = ANOMALIES.map((anomaly) => anomaly.id);

/**
 * Запускає аномалії періодично (раз на `intervalHours`) і веде тренд зносу підшипника Н1.
 */
export class AnomalyScheduler {
  private active: { anomaly: Anomaly; endsAt: number } | null = null;
  private nextStartAt: number;

  constructor(
    private readonly station: Station,
    private readonly log: (message: string) => void,
  ) {
    this.nextStartAt = station.time + config.anomalies.intervalHours * 3600;
  }

  /** Ідентифікатор активної аномалії або null (для міток навчального набору) */
  get activeId(): string | null {
    return this.active?.anomaly.id ?? null;
  }

  step(dt: number): void {
    this.updateBearingWear(dt);

    if (this.active && this.station.time >= this.active.endsAt) {
      this.active.anomaly.end(this.station);
      this.log(`Завершено: ${this.active.anomaly.name}`);
      this.active = null;
    }

    if (!this.active && this.station.time >= this.nextStartAt) {
      this.begin(pickRandom(ANOMALIES));
      this.nextStartAt += config.anomalies.intervalHours * 3600;
    }
  }

  /**
   * Ручний запуск аномалії за ідентифікатором (для демонстрації). Поточна аномалія завершується.
   * stop — лише завершити поточну.
   */
  trigger(id: string): void {
    const anomaly = ANOMALIES.find((candidate) => candidate.id === id);
    if (!anomaly && id !== 'stop') {
      this.log(`Невідома аномалія «${id}», доступні: ${ANOMALY_IDS.join(', ')}, stop`);
      return;
    }
    if (this.active) {
      this.active.anomaly.end(this.station);
      this.log(`Завершено: ${this.active.anomaly.name}`);
      this.active = null;
    }
    if (anomaly) this.begin(anomaly);
  }

  private begin(anomaly: Anomaly): void {
    anomaly.start(this.station);
    this.active = { anomaly, endsAt: this.station.time + anomaly.durationHours * 3600 };
    this.log(`Почалося: ${anomaly.name}`);
  }

  /** Тренд: підшипник Н1 поступово зношується, поки насос працює. */
  private updateBearingWear(dt: number): void {
    const [pump1] = this.station.pumps;
    if (pump1.speed > 0) {
      pump1.wear += (config.anomalies.bearingWearPerHour * dt) / 3600;
    }
  }
}
