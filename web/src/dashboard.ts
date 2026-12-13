/**
 * Інформаційна панель поряд зі сценою:
 * - поточні значення ключових показників (з Ditto, у реальному часі);
 * - стан кожного елемента станції;
 * - графіки часових рядів за обраний період (з TimescaleDB через API історії);
 * - КП 6: прогноз вібрації з довірчим коридором і позначки аномалій від ML-моделі на графіках.
 */
import { fetchAnomalies, fetchForecast, fetchHistory, ForecastChart, HistoryChart, type ChartSpec } from './charts.ts';
import { COMPONENT_TITLES, COMPONENTS, type ComponentName } from './model.ts';
import { LEVEL_TITLES, worst, type ComponentStatus } from './status.ts';
import type { TwinSource } from './twin-source.ts';

const PERIODS = [
  { minutes: 15, label: '15 хв' },
  { minutes: 60, label: '1 год' },
  { minutes: 360, label: '6 год' },
  { minutes: 1440, label: '24 год' },
];
const HISTORY_REFRESH_MS = 10_000;

const CHARTS: ChartSpec[] = [
  {
    title: 'Тиск',
    unit: 'бар',
    series: [
      { sensor: 'outlet.pressure', label: 'На виході' },
      { sensor: 'inlet.pressure', label: 'На вході' },
    ],
  },
  { title: 'Витрата', unit: 'м³/год', series: [{ sensor: 'outlet.flow', label: 'Витрата' }] },
  {
    title: 'Вібрація',
    unit: 'мм/с',
    series: [
      { sensor: 'pump1.vibration', label: 'Насос 1' },
      { sensor: 'pump2.vibration', label: 'Насос 2' },
    ],
    thresholds: [
      { value: 4.5, level: 'warning' },
      { value: 7.1, level: 'alarm' },
    ],
  },
  {
    title: 'Потужність',
    unit: 'кВт',
    series: [
      { sensor: 'pump1.power', label: 'Насос 1' },
      { sensor: 'pump2.power', label: 'Насос 2' },
    ],
  },
];

const MODE_TITLES: Record<string, string> = { auto: 'Автоматичний', night: 'Нічний', service: 'Сервісний' };

export class Dashboard {
  private readonly header: HTMLElement;
  private readonly kpis: HTMLElement;
  private readonly statusList: HTMLElement;
  private readonly historyStatus: HTMLElement;
  private readonly periodButtons = new Map<number, HTMLButtonElement>();
  private readonly charts: HistoryChart[] = [];
  private readonly forecast: ForecastChart;
  private minutes = PERIODS[0]!.minutes;

  constructor(
    root: HTMLElement,
    private readonly twins: TwinSource,
    onSelect: (name: ComponentName) => void,
  ) {
    root.innerHTML = `
      <div class="dashboard-header"></div>
      <div class="kpis"></div>
      <ul class="status-list"></ul>
      <h2 class="section-title">Предиктивне обслуговування</h2>
      <div class="chart forecast"></div>
      <div class="history-header">
        <h2>Історія</h2>
        <div class="periods"></div>
      </div>
      <div class="anomaly-legend"><span class="anomaly-swatch"></span>аномалія (ML-модель)</div>
      <div class="charts"></div>
      <p class="muted history-status"></p>`;

    this.header = root.querySelector('.dashboard-header')!;
    this.kpis = root.querySelector('.kpis')!;
    this.statusList = root.querySelector('.status-list')!;
    this.historyStatus = root.querySelector('.history-status')!;

    this.statusList.addEventListener('click', (event) => {
      const item = (event.target as HTMLElement).closest<HTMLElement>('li[data-name]');
      if (item) onSelect(item.dataset['name'] as ComponentName);
    });

    const periods = root.querySelector<HTMLElement>('.periods')!;
    for (const { minutes, label } of PERIODS) {
      const button = document.createElement('button');
      button.textContent = label;
      button.addEventListener('click', () => this.setPeriod(minutes));
      periods.append(button);
      this.periodButtons.set(minutes, button);
    }

    this.forecast = new ForecastChart(root.querySelector<HTMLElement>('.forecast')!);

    const chartsRoot = root.querySelector<HTMLElement>('.charts')!;
    for (const spec of CHARTS) {
      const container = document.createElement('div');
      container.className = 'chart';
      chartsRoot.append(container);
      this.charts.push(new HistoryChart(container, spec));
    }

    this.setPeriod(this.minutes);
    setInterval(() => void this.refreshHistory(), HISTORY_REFRESH_MS);
  }

  /** Оновити поточні значення і стан елементів (викликається на кожну зміну двійників) */
  renderLive(statuses: Record<ComponentName, ComponentStatus>): void {
    const level = worst(COMPONENTS.map((name) => statuses[name].level));
    this.header.innerHTML = `<h1>Насосна станція</h1><span class="badge" data-level="${level}">${LEVEL_TITLES[level]}</span>`;

    const value = (thing: Parameters<TwinSource['value']>[0], feature: string, property: string): number | null => {
      const raw = this.twins.value(thing, feature, property);
      return typeof raw === 'number' ? raw : null;
    };
    const power = [value('pump1', 'electrical', 'power'), value('pump2', 'electrical', 'power')];
    const totalPower = power.every((p) => p === null) ? null : power.reduce<number>((sum, p) => sum + (p ?? 0), 0);
    const setpoint = value('cabinet', 'control', 'setpoint');
    const mode = this.twins.value('cabinet', 'control', 'mode');

    this.kpis.innerHTML = [
      kpi('Тиск на виході', value('outlet', 'hydraulics', 'pressure'), 'бар', 2, setpoint === null ? '' : `уставка ${setpoint.toFixed(1)}`),
      kpi('Витрата', value('outlet', 'hydraulics', 'flow'), 'м³/год', 1),
      kpi('Тиск на вході', value('inlet', 'hydraulics', 'pressure'), 'бар', 2),
      kpi('Потужність', totalPower, 'кВт', 1),
      kpi('Працює насосів', value('station', 'summary', 'runningPumps'), 'з 2', 0),
      kpiText('Режим', typeof mode === 'string' ? (MODE_TITLES[mode] ?? mode) : '—'),
      this.mlTile(),
    ].join('');

    this.statusList.innerHTML = COMPONENTS.map(
      (name) => `<li data-name="${name}"><span>${COMPONENT_TITLES[name]}</span>
        <span class="badge" data-level="${statuses[name].level}">${LEVEL_TITLES[statuses[name].level]}</span></li>`,
    ).join('');
  }

  /** Плитка ML-аналітики (КП 6): чи бачить модель аномалію і чому */
  private mlTile(): string {
    const anomaly = this.twins.value('station', 'analytics', 'anomaly');
    const reason = this.twins.value('station', 'analytics', 'anomalyReason');
    const score = this.twins.value('station', 'analytics', 'anomalyScore');
    const text = anomaly === null ? '—' : anomaly ? 'Аномалія' : 'Норма';
    const note = anomaly && typeof reason === 'string' ? reason : typeof score === 'number' ? `оцінка ${score.toFixed(2)}` : '';
    return `<div class="kpi kpi-wide" data-anomaly="${anomaly === true}"><div class="kpi-label">ML-аналітика (One-Class SVM)</div>
      <div class="kpi-value kpi-value-text">${text}</div><div class="kpi-note">${note}</div></div>`;
  }

  private setPeriod(minutes: number): void {
    this.minutes = minutes;
    for (const [key, button] of this.periodButtons) button.classList.toggle('active', key === minutes);
    void this.refreshHistory();
  }

  private async refreshHistory(): Promise<void> {
    const sensors = [...new Set(this.charts.flatMap((chart) => chart.sensors))];
    const [history, anomalies, forecast] = await Promise.allSettled([
      fetchHistory(sensors, this.minutes),
      fetchAnomalies(this.minutes),
      fetchForecast(),
    ]);
    if (forecast.status === 'fulfilled') this.forecast.setData(forecast.value);

    if (history.status === 'fulfilled') {
      const intervals = anomalies.status === 'fulfilled' ? anomalies.value : [];
      for (const chart of this.charts) chart.setData(history.value, intervals);
      const time = new Date().toLocaleTimeString('uk-UA');
      this.historyStatus.textContent =
        `Оновлено о ${time} · усереднення по ${history.value.bucketSeconds} с · аномалій за період: ${intervals.length}`;
    } else {
      this.historyStatus.textContent = 'Сховище історії недоступне (запущено pnpm dev:api?)';
    }
  }
}

function kpi(label: string, value: number | null, unit: string, digits: number, note = ''): string {
  const text = value === null ? '—' : value.toFixed(digits);
  return `<div class="kpi"><div class="kpi-label">${label}</div>
    <div class="kpi-value">${text} <span class="kpi-unit">${unit}</span></div>
    <div class="kpi-note">${note}</div></div>`;
}

function kpiText(label: string, text: string): string {
  return `<div class="kpi"><div class="kpi-label">${label}</div><div class="kpi-value kpi-value-text">${text}</div><div class="kpi-note"></div></div>`;
}
