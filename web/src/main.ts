/**
 * Вебзастосунок 3D-візуалізації цифрового двійника насосної станції.
 */
import { BINDINGS, formatReading } from './bindings.ts';
import { COMPONENT_TITLES, COMPONENTS, findComponent, loadStationModel, type ComponentName } from './model.ts';
import { StationScene } from './scene.ts';
import { TwinSource, type ConnectionStatus, type ThingName } from './twin-source.ts';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const toolbar = document.querySelector<HTMLElement>('#toolbar')!;
const sidebar = document.querySelector<HTMLElement>('#sidebar')!;
const connection = document.querySelector<HTMLElement>('#connection')!;

const view = new StationScene(canvas);
const model = await loadStationModel();
view.scene.add(model.root);

// ---------- Дані двійників ----------

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connecting: 'Підключення до Ditto…',
  online: 'Ditto: на зв’язку',
  offline: 'Ditto: немає зв’язку',
};

const twins = new TwinSource((status) => {
  connection.textContent = STATUS_TEXT[status];
  connection.dataset['status'] = status;
});

twins.subscribe((name) => {
  if (name === (selected ?? 'station')) renderSidebar();
});

twins.start();

// ---------- Бічна панель ----------

let selected: ComponentName | null = null;

/** Поточні значення обраного елемента (або станції загалом, якщо нічого не обрано) */
function renderSidebar(): void {
  const name: ThingName = selected ?? 'station';
  const title = selected ? COMPONENT_TITLES[selected] : 'Насосна станція';
  const rows = BINDINGS[name]
    .map((reading) => {
      const value = formatReading(reading, twins.value(name, reading.feature, reading.property));
      return `<tr><td>${reading.label}</td><td>${value}</td></tr>`;
    })
    .join('');

  sidebar.innerHTML = `
    <h1>${title}</h1>
    <p class="muted">nspt.station1:${name}</p>
    <table class="readings">${rows}</table>`;
}

// ---------- Вибір елемента ----------

const buttons = new Map<ComponentName | null, HTMLButtonElement>();

function select(name: ComponentName | null): void {
  selected = name;
  view.select(name ? model.components[name] : null);
  if (name) view.focusOn(model.components[name]);
  else view.resetView();

  for (const [key, button] of buttons) button.classList.toggle('active', key === name);
  renderSidebar();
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

select(null);
