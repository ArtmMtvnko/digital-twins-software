/**
 * Сповіщення про зміну стану елементів станції.
 *
 * Перехід елемента в попередження чи аварію (або поява нової причини) — звуковий сигнал
 * відповідного рівня, голосове повідомлення і рядок у банері над сценою.
 * Аварійний сигнал повторюється, доки оператор не квитує аварію кнопкою (як у ПЛК/SCADA),
 * попередження звучить один раз. Повернення елемента до норми — короткий сигнал «норма».
 * Перехід у «немає даних» звуком не супроводжується: для цього є індикатор зв’язку.
 */
import { COMPONENT_TITLES, COMPONENTS, type ComponentName } from './model.ts';
import type { Sound } from './sound.ts';
import { LEVEL_TITLES, type ComponentStatus, type Level } from './status.ts';

const ALARM_REPEAT_MS = 5000;

interface ActiveAlert {
  name: ComponentName;
  level: 'warning' | 'alarm';
  reasons: string[];
  acknowledged: boolean;
}

export class Alerts {
  private readonly previous = new Map<ComponentName, ComponentStatus>();
  private readonly active = new Map<ComponentName, ActiveAlert>();

  constructor(
    private readonly sound: Sound,
    private readonly banner: HTMLElement,
  ) {
    setInterval(() => {
      if (this.unacknowledgedAlarms().length > 0) this.sound.play('alarm');
    }, ALARM_REPEAT_MS);

    banner.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.acknowledge')) this.acknowledge();
    });
  }

  /** Порівняти новий стан з попереднім і сповістити про зміни */
  update(statuses: Record<ComponentName, ComponentStatus>): void {
    for (const name of COMPONENTS) {
      const status = statuses[name];
      const before = this.previous.get(name);
      this.previous.set(name, status);
      if (before && sameStatus(before, status)) continue;

      if (status.level === 'warning' || status.level === 'alarm') {
        // Нове — якщо сповіщення для елемента ще не було, рівень зріс або з’явилась нова причина.
        // Порівнюємо з активним сповіщенням, а не з попереднім станом, щоб після тимчасової
        // втрати даних (unknown) та сама аварія не сповіщалась удруге
        const current = this.active.get(name);
        const isNew =
          !current ||
          severity(status.level) > severity(current.level) ||
          status.reasons.some((reason) => !current.reasons.includes(reason));
        this.active.set(name, {
          name,
          level: status.level,
          reasons: status.reasons,
          acknowledged: !isNew && (current?.acknowledged ?? false), // нове потребує нового квитування
        });
        if (isNew) this.announce(name, status);
      } else if (status.level === 'normal' && this.active.delete(name)) {
        this.sound.play('resolved');
      }
      // unknown: активні сповіщення лишаються, доки не надійдуть дані
    }
    this.render();
  }

  /** Квитувати всі поточні аварії: повторний звук припиняється, банер лишається до усунення */
  acknowledge(): void {
    for (const alert of this.active.values()) alert.acknowledged = true;
    speechSynthesis.cancel();
    this.render();
  }

  private announce(name: ComponentName, status: ComponentStatus): void {
    const level = status.level as 'warning' | 'alarm';
    this.sound.play(level);
    this.sound.speak(`${LEVEL_TITLES[level]}. ${COMPONENT_TITLES[name]}. ${status.reasons.join('. ')}`);
  }

  private unacknowledgedAlarms(): ActiveAlert[] {
    return [...this.active.values()].filter((alert) => alert.level === 'alarm' && !alert.acknowledged);
  }

  private render(): void {
    const alerts = [...this.active.values()].sort((a, b) => severity(b.level) - severity(a.level));
    this.banner.hidden = alerts.length === 0;
    if (alerts.length === 0) return;

    const rows = alerts
      .map(
        (alert) => `<li data-level="${alert.level}">
          <strong>${LEVEL_TITLES[alert.level]}: ${COMPONENT_TITLES[alert.name]}</strong> — ${alert.reasons.join(', ')}
          ${alert.acknowledged ? '<span class="muted">(квитовано)</span>' : ''}</li>`,
      )
      .join('');
    const button = this.unacknowledgedAlarms().length > 0 ? '<button class="acknowledge">Квитувати</button>' : '';
    this.banner.innerHTML = `<ul>${rows}</ul>${button}`;
  }
}

function severity(level: Level): number {
  return { normal: 0, unknown: 1, warning: 2, alarm: 3 }[level];
}

function sameStatus(a: ComponentStatus, b: ComponentStatus): boolean {
  return a.level === b.level && a.reasons.join() === b.reasons.join();
}
