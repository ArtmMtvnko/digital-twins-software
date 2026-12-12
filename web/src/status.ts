/**
 * Стан елементів станції для кольорового кодування: норма, попередження, аварія.
 *
 * Пороги (вібрація, температура, тиск) уже застосовано в сервісі синхронізації (робота 3):
 * двійники містять готові рівні vibrationLevel, temperatureLevel, pressureStatus.
 * Тут вони лише зводяться до одного рівня на елемент сцени.
 */
import type { ComponentName } from './model.ts';
import type { TwinSource } from './twin-source.ts';

/** unknown — даних немає або вони застарілі (зв’язок втрачено) */
export type Level = 'normal' | 'warning' | 'alarm' | 'unknown';

export interface ComponentStatus {
  level: Level;
  /** Причини попередження чи аварії, для спливної панелі */
  reasons: string[];
}

export const LEVEL_TITLES: Record<Level, string> = {
  normal: 'Норма',
  warning: 'Попередження',
  alarm: 'Аварія',
  unknown: 'Немає даних',
};

const SEVERITY: Record<Level, number> = { normal: 0, unknown: 1, warning: 2, alarm: 3 };

/** Найгірший із рівнів */
export function worst(levels: Level[]): Level {
  return levels.reduce<Level>((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a), 'normal');
}

export function componentStatus(name: ComponentName, twins: TwinSource, online: boolean): ComponentStatus {
  if (!online) return { level: 'unknown', reasons: ['Немає зв’язку з платформою двійника'] };
  if (twins.value('station', 'summary', 'stale') === true) {
    return { level: 'unknown', reasons: ['Дані від станції не надходять'] };
  }

  const alarms: string[] = [];
  const warnings: string[] = [];

  switch (name) {
    case 'inlet':
      if (twins.value('inlet', 'hydraulics', 'dryRun') === true) alarms.push('Сухий хід: немає води на вході');
      break;

    case 'pump1':
    case 'pump2': {
      if (twins.value(name, 'operation', 'state') === 'fault') alarms.push('Аварійна зупинка насоса');
      const vibration = twins.value(name, 'condition', 'vibrationLevel');
      if (vibration === 'critical') alarms.push('Критична вібрація');
      if (vibration === 'warning') warnings.push('Підвищена вібрація');
      const temperature = twins.value(name, 'condition', 'temperatureLevel');
      if (temperature === 'critical') alarms.push('Перегрів підшипника');
      if (temperature === 'warning') warnings.push('Підвищена температура підшипника');
      break;
    }

    case 'outlet':
      if (twins.value('station', 'summary', 'pressureStatus') === 'low') warnings.push('Тиск на виході нижче уставки');
      break;

    case 'cabinet':
      if (twins.value('cabinet', 'control', 'mode') === 'service') warnings.push('Сервісний режим');
      break;
  }

  // ML-аналітика (КП 6): аномалія, яку виявила модель, позначається на елементі, до якого належить
  // ознака з найбільшим відхиленням (pump — насос, що зараз працює)
  if (twins.value('station', 'analytics', 'anomaly') === true && mlComponents(twins).includes(name)) {
    warnings.push(`Аномалія (ML): ${String(twins.value('station', 'analytics', 'anomalyReason') ?? '')}`);
  }

  if (alarms.length > 0) return { level: 'alarm', reasons: [...alarms, ...warnings] };
  if (warnings.length > 0) return { level: 'warning', reasons: warnings };
  return { level: 'normal', reasons: [] };
}

/** Елементи сцени, яких стосується аномалія від ML-моделі */
function mlComponents(twins: TwinSource): ComponentName[] {
  const component = twins.value('station', 'analytics', 'anomalyComponent');
  if (component === 'pump') {
    const running = (['pump1', 'pump2'] as const).filter((pump) => twins.value(pump, 'operation', 'state') === 'running');
    return running.length > 0 ? [...running] : ['pump1', 'pump2'];
  }
  return typeof component === 'string' ? [component as ComponentName] : [];
}
