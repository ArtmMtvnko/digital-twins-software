/**
 * Вебзастосунок 3D-візуалізації цифрового двійника насосної станції.
 */
import { COMPONENT_TITLES, COMPONENTS, findComponent, loadStationModel, type ComponentName } from './model.ts';
import { StationScene } from './scene.ts';

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const toolbar = document.querySelector<HTMLElement>('#toolbar')!;
const sidebar = document.querySelector<HTMLElement>('#sidebar')!;

const view = new StationScene(canvas);
const model = await loadStationModel();
view.scene.add(model.root);

// ---------- Вибір елемента ----------

let selected: ComponentName | null = null;
const buttons = new Map<ComponentName | null, HTMLButtonElement>();

function select(name: ComponentName | null): void {
  selected = name;
  view.select(name ? model.components[name] : null);
  if (name) view.focusOn(model.components[name]);
  else view.resetView();

  for (const [key, button] of buttons) button.classList.toggle('active', key === name);
  sidebar.innerHTML = name
    ? `<h1>${COMPONENT_TITLES[name]}</h1><p class="muted">${model.components[name].userData['thingId']}</p>`
    : '<h1>Насосна станція</h1><p class="muted">Оберіть елемент на сцені</p>';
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
