/**
 * Вебзастосунок 3D-візуалізації цифрового двійника насосної станції.
 */
import { Alerts } from './alerts.ts';
import { runBenchmark } from './benchmark.ts';
import { BINDINGS } from './bindings.ts';
import { Dashboard } from './dashboard.ts';
import { StationEffects } from './effects.ts';
import { COMPONENT_TITLES, COMPONENTS, findComponent, loadStationModel, type ComponentName } from './model.ts';
import { Popup } from './popup.ts';
import { StationScene } from './scene.ts';
import { Sound } from './sound.ts';
import { componentStatus, worst, type ComponentStatus } from './status.ts';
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

// ---------- Звукові сповіщення ----------

const sound = new Sound();
const alerts = new Alerts(sound, document.querySelector<HTMLElement>('#alert-banner')!);
const soundToggle = document.querySelector<HTMLButtonElement>('#sound-toggle')!;

soundToggle.addEventListener('click', () => {
  if (sound.enabled) sound.disable();
  else {
    sound.enable();
    sound.play('resolved'); // перевірка, що звук працює
  }
  soundToggle.textContent = sound.enabled ? '🔊 Звук увімкнено' : '🔇 Звук вимкнено';
  soundToggle.classList.toggle('on', sound.enabled);
});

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

const dashboard = new Dashboard(sidebar, twins, (name) => select(name));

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
  dashboard.renderLive(statuses);
  alerts.update(statuses);
}

// ---------- Спливна панель ----------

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

// ?bench — вимірювання продуктивності на згенерованих даних замість підключення до Ditto
if (new URLSearchParams(location.search).has('bench')) {
  online = true;
  connection.textContent = 'Бенчмарк: дані генеруються';
  void runBenchmark(twins, view, document.querySelector<HTMLElement>('#bench')!);
} else {
  twins.start();
}
