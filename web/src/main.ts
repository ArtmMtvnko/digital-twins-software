/**
 * Вебзастосунок 3D-візуалізації цифрового двійника насосної станції.
 */
import { BINDINGS, formatReading } from './bindings.ts';
import { StationEffects } from './effects.ts';
import { COMPONENT_TITLES, COMPONENTS, findComponent, loadStationModel, type ComponentName } from './model.ts';
import { Popup } from './popup.ts';
import { StationScene } from './scene.ts';
import { componentStatus, LEVEL_TITLES, worst, type ComponentStatus } from './status.ts';
import { TwinSource, type ConnectionStatus } from './twin-source.ts';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const toolbar = document.querySelector<HTMLElement>('#toolbar')!;
const sidebar = document.querySelector<HTMLElement>('#sidebar')!;
const connection = document.querySelector<HTMLElement>('#connection')!;

const view = new StationScene(canvas);
const model = await loadStationModel();
view.scene.add(model.root);

const effects = new StationEffects(model);
view.onFrame((dt) => effects.update(dt));
const popup = new Popup();

// ---------- Дані двійників ----------

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connecting: 'Підключення до Ditto…',
  online: 'Ditto: на зв’язку',
  offline: 'Ditto: немає зв’язку',
};

let online = false;
let selected: ComponentName | null = null;
let statuses = {} as Record<ComponentName, ComponentStatus>;

const twins = new TwinSource((status) => {
  connection.textContent = STATUS_TEXT[status];
  connection.dataset['status'] = status;
  online = status === 'online';
  refresh();
});
twins.subscribe(() => refresh());

/** Перерахувати стан елементів і оновити сцену та панелі */
function refresh(): void {
  for (const name of COMPONENTS) {
    statuses[name] = componentStatus(name, twins, online);
    effects.setLevel(name, statuses[name].level);
  }
  effects.setStationLevel(worst(COMPONENTS.map((name) => statuses[name].level)));

  for (const pump of ['pump1', 'pump2'] as const) {
    const known = statuses[pump].level !== 'unknown';
    const rpm = Number(twins.value(pump, 'hydraulics', 'speed') ?? 0);
    const vibration = Number(twins.value(pump, 'condition', 'vibration') ?? 0);
    const vibrating = twins.value(pump, 'condition', 'vibrationLevel') !== 'normal';
    effects.setPumpMotion(pump, known ? rpm : 0, known && vibrating ? vibration : 0);
  }

  renderPopup();
  renderSidebar();
}

// ---------- Спливна панель і бічна панель ----------

function renderPopup(): void {
  if (!selected) return;
  popup.render({
    title: COMPONENT_TITLES[selected],
    status: statuses[selected],
    readings: BINDINGS[selected].map((reading) => ({
      reading,
      value: twins.value(selected!, reading.feature, reading.property),
    })),
  });
}

/** Зведені показники станції і стан кожного елемента */
function renderSidebar(): void {
  const summary = BINDINGS.station
    .map((reading) => {
      const value = formatReading(reading, twins.value('station', reading.feature, reading.property));
      return `<tr><td>${reading.label}</td><td>${value}</td></tr>`;
    })
    .join('');
  const list = COMPONENTS.map(
    (name) => `<li data-name="${name}"><span>${COMPONENT_TITLES[name]}</span>
      <span class="badge" data-level="${statuses[name].level}">${LEVEL_TITLES[statuses[name].level]}</span></li>`,
  ).join('');

  sidebar.innerHTML = `
    <h1>Насосна станція</h1>
    <table class="readings">${summary}</table>
    <ul class="status-list">${list}</ul>`;
}

sidebar.addEventListener('click', (event) => {
  const item = (event.target as HTMLElement).closest<HTMLElement>('li[data-name]');
  if (item) select(item.dataset['name'] as ComponentName);
});

// ---------- Вибір елемента ----------

const buttons = new Map<ComponentName | null, HTMLButtonElement>();

function select(name: ComponentName | null): void {
  selected = name;
  effects.select(name);
  popup.attach(name ? model.components[name] : null);
  if (name) view.focusOn(model.components[name]);
  else view.resetView();

  for (const [key, button] of buttons) button.classList.toggle('active', key === name);
  renderPopup();
}

function addButton(name: ComponentName | null, title: string): void {
  const button = document.createElement('button');
  button.textContent = title;
  button.addEventListener('click', () => select(name));
  toolbar.append(button);
  buttons.set(name, button);
}

addButton(null, 'Загальний вигляд');
for (const name of COMPONENTS) addButton(name, COMPONENT_TITLES[name]);

// Клік, а не перетягування камери: кнопку відпущено майже там, де натиснуто
let downX = 0;
let downY = 0;
canvas.addEventListener('pointerdown', (event) => {
  downX = event.clientX;
  downY = event.clientY;
});
canvas.addEventListener('click', (event) => {
  if (Math.hypot(event.clientX - downX, event.clientY - downY) > 4) return;
  const hit = view.pick(event);
  const name = hit ? findComponent(hit) : null;
  if (name && name !== selected) select(name);
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') select(null);
});

refresh();
select(null);
twins.start();
