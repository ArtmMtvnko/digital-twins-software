/**
 * Джерело даних реального часу — двійники станції в Eclipse Ditto (робота 4).
 *
 * 1. При підключенні завантажує повний стан усіх двійників (GET /api/2/things?ids=…).
 * 2. Далі слухає зміни через Server-Sent Events (EventSource). Кожна подія містить лише
 *    змінену частину двійника — вона накладається на збережений стан.
 * Якщо з’єднання обірвалось, EventSource перепідключається сам. Якщо ж Ditto недоступний
 * (сервер відповів помилкою), EventSource закривається — тоді перепідключаємось вручну.
 * Після кожного підключення стан завантажується повністю, щоб не втратити зміни за час обриву.
 */
import type { Thing } from '../../src/ditto/client.ts';

export const NAMESPACE = 'nspt.station1';
export const THING_NAMES = ['station', 'inlet', 'pump1', 'pump2', 'outlet', 'cabinet'] as const;
export type ThingName = (typeof THING_NAMES)[number];

export type ConnectionStatus = 'connecting' | 'online' | 'offline';

type Listener = (name: ThingName) => void;

const API = '/api/2';
const RECONNECT_DELAY_MS = 3000;

export class TwinSource {
  private readonly things = new Map<ThingName, Thing>();
  private readonly listeners: Listener[] = [];
  private events: EventSource | null = null;

  constructor(private readonly onStatus: (status: ConnectionStatus) => void) {}

  /** Підписатися на зміни: викликається з назвою двійника, що змінився */
  subscribe(listener: Listener): void {
    this.listeners.push(listener);
  }

  /** Поточне значення властивості двійника або null */
  value(name: ThingName, feature: string, property: string): unknown {
    return this.things.get(name)?.features?.[feature]?.properties?.[property] ?? null;
  }

  start(): void {
    this.onStatus('connecting');
    const ids = THING_NAMES.map((name) => `${NAMESPACE}:${name}`).join(',');
    this.events = new EventSource(`${API}/things?namespaces=${NAMESPACE}`);

    this.events.onopen = () => {
      void this.loadAll(ids).then(
        () => this.onStatus('online'),
        () => this.onStatus('offline'),
      );
    };
    this.events.onerror = () => {
      if (this.events?.readyState !== EventSource.CLOSED) {
        this.onStatus('connecting'); // EventSource перепідключиться сам
        return;
      }
      this.onStatus('offline');
      setTimeout(() => this.start(), RECONNECT_DELAY_MS);
    };
    this.events.onmessage = (event: MessageEvent<string>) => {
      if (event.data.trim() === '') return; // порожні події Ditto надсилає, щоб тримати з’єднання
      this.applyChange(JSON.parse(event.data) as Thing);
    };
  }

  private async loadAll(ids: string): Promise<void> {
    const response = await fetch(`${API}/things?ids=${ids}`);
    if (!response.ok) throw new Error(`Ditto: ${response.status}`);
    for (const thing of (await response.json()) as Thing[]) {
      const name = nameOf(thing);
      if (!name) continue;
      this.things.set(name, thing);
      this.notify(name);
    }
  }

  /** Накласти змінену частину двійника на збережений стан (також використовує бенчмарк) */
  applyChange(change: Thing): void {
    const name = nameOf(change);
    if (!name) return;

    const thing = this.things.get(name) ?? { thingId: change.thingId, features: {} };
    thing.features ??= {};
    for (const [feature, content] of Object.entries(change.features ?? {})) {
      const properties = (thing.features[feature] ??= {}).properties ?? {};
      thing.features[feature]!.properties = { ...properties, ...content.properties };
    }
    this.things.set(name, thing);
    this.notify(name);
  }

  private notify(name: ThingName): void {
    for (const listener of this.listeners) listener(name);
  }
}

function nameOf(thing: Thing): ThingName | null {
  const name = thing.thingId.slice(NAMESPACE.length + 1);
  return (THING_NAMES as readonly string[]).includes(name) ? (name as ThingName) : null;
}
