/**
 * Прив’язка телеметрії до елементів 3D-моделі: які властивості якого двійника
 * показуються для кожного вузла сцени. Вузол моделі й двійник мають однакові імена.
 */
import type { ThingName } from './twin-source.ts';

export interface Reading {
  label: string;
  feature: string;
  property: string;
  unit?: string;
  digits?: number;
}

export const BINDINGS: Record<ThingName, Reading[]> = {
  station: [
    { label: 'Працюючих насосів', feature: 'summary', property: 'runningPumps' },
    { label: 'Стан тиску', feature: 'summary', property: 'pressureStatus' },
    { label: 'Підвищення тиску', feature: 'summary', property: 'pressureBoost', unit: 'бар', digits: 2 },
    { label: 'Питома енерговитрата', feature: 'summary', property: 'specificEnergy', unit: 'кВт·год/м³', digits: 3 },
    { label: 'Дані застарілі', feature: 'summary', property: 'stale' },
    { label: 'ML: аномалія', feature: 'analytics', property: 'anomaly' },
    { label: 'ML: пояснення', feature: 'analytics', property: 'anomalyReason' },
  ],
  inlet: [
    { label: 'Тиск на вході', feature: 'hydraulics', property: 'pressure', unit: 'бар', digits: 2 },
    { label: 'Сухий хід', feature: 'hydraulics', property: 'dryRun' },
  ],
  pump1: pumpReadings(),
  pump2: pumpReadings(),
  outlet: [
    { label: 'Тиск на виході', feature: 'hydraulics', property: 'pressure', unit: 'бар', digits: 2 },
    { label: 'Витрата', feature: 'hydraulics', property: 'flow', unit: 'м³/год', digits: 1 },
    { label: 'Витрата (сер. 1 хв)', feature: 'hydraulics', property: 'flowAvg1min', unit: 'м³/год', digits: 1 },
  ],
  cabinet: [
    { label: 'Режим', feature: 'control', property: 'mode' },
    { label: 'Уставка тиску', feature: 'control', property: 'setpoint', unit: 'бар', digits: 1 },
  ],
};

function pumpReadings(): Reading[] {
  return [
    { label: 'Стан', feature: 'operation', property: 'state' },
    { label: 'Оберти', feature: 'hydraulics', property: 'speed', unit: 'об/хв', digits: 0 },
    { label: 'Потужність', feature: 'electrical', property: 'power', unit: 'кВт', digits: 1 },
    { label: 'Вібрація', feature: 'condition', property: 'vibration', unit: 'мм/с', digits: 2 },
    { label: 'Рівень вібрації', feature: 'condition', property: 'vibrationLevel' },
    { label: 'Температура підшипника', feature: 'condition', property: 'bearingTemperature', unit: '°C', digits: 1 },
    { label: 'Рівень температури', feature: 'condition', property: 'temperatureLevel' },
  ];
}

/** Значення для показу: число з потрібною кількістю знаків і одиницею, «—» якщо даних немає */
export function formatReading(reading: Reading, value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') {
    const text = reading.digits === undefined ? String(value) : value.toFixed(reading.digits);
    return reading.unit ? `${text} ${reading.unit}` : text;
  }
  if (typeof value === 'boolean') return value ? 'так' : 'ні';
  return String(value);
}
