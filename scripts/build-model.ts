/**
 * Генерує спрощену 3D-модель насосної станції у форматі glTF (web/public/models/station.glb).
 *
 * Модель збирається з примітивів (циліндри, бокси). Ієрархія вузлів повторює граф двійників Ditto:
 *
 *   station
 *   ├── building          — підлога (не має двійника)
 *   ├── inlet             — вхідний колектор
 *   ├── pump-unit         — насосний агрегат
 *   │   ├── pump1
 *   │   └── pump2
 *   ├── outlet            — напірний колектор, гідроакумулятор, витратомір
 *   └── cabinet           — шафа керування (ПЛК)
 *
 * Вузол кожної складової має ім’я двійника і userData.thingId (потрапляє в extras у glTF),
 * тож сцена знаходить елемент за ідентифікатором двійника. Деталі всередині названі
 * <складова>_<деталь>, наприклад pump1_motor. Розміри — у метрах.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { thingId, type ThingName } from '../src/ditto/models.ts';

const OUTPUT_DIR = 'web/public/models';
const OUTPUT_FILE = `${OUTPUT_DIR}/station.glb`;

const COLORS = {
  floor: 0xb0b4b8,
  pipe: 0x8a9399,
  pumpCasing: 0x2f6db5,
  motor: 0x4a5866,
  frame: 0x3b3f44,
  fan: 0xd0d4d8,
  valve: 0x5d6d7e, // не червоний: червоний на сцені означає аварію
  gauge: 0xf0f0f0,
  tank: 0x2e86c1,
  flowmeter: 0x1abc9c,
  cabinet: 0xd5d8dc,
  screen: 0x1c2833,
  lamp: 0x7f8c8d,
};

// Висоти осей труб і колекторів
const SHAFT_Y = 0.4;     // вісь насоса і вхідного колектора
const OUTLET_Y = 1.6;    // напірний колектор
const INLET_Z = -1.3;    // вхідний колектор позаду насосів
const OUTLET_Z = -0.25;  // напірний колектор над корпусами насосів

// ---------- Допоміжні функції ----------

/** Деталь моделі: меш з власним матеріалом (щоб кожен елемент можна було підсвітити окремо) */
function part(name: string, geometry: THREE.BufferGeometry, color: number): THREE.Mesh {
  const material = new THREE.MeshStandardMaterial({ name, color, metalness: 0.3, roughness: 0.6 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  return mesh;
}

function box(name: string, w: number, h: number, d: number, color: number): THREE.Mesh {
  return part(name, new THREE.BoxGeometry(w, h, d), color);
}

/** Циліндр уздовж осі axis з центром у (x, y, z) */
function cylinder(
  name: string, radius: number, length: number, axis: 'x' | 'y' | 'z',
  [x, y, z]: [number, number, number], color: number,
): THREE.Mesh {
  const mesh = part(name, new THREE.CylinderGeometry(radius, radius, length, 32), color);
  if (axis === 'x') mesh.rotation.z = Math.PI / 2;
  if (axis === 'z') mesh.rotation.x = Math.PI / 2;
  mesh.position.set(x, y, z);
  return mesh;
}

/** Вузол складової станції, прив’язаний до двійника */
function component(name: ThingName, ...children: THREE.Object3D[]): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  group.userData = { thingId: thingId(name) };
  group.add(...children);
  return group;
}

// ---------- Складові станції ----------

function building(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'building';
  const floor = box('building_floor', 8, 0.1, 5, COLORS.floor);
  floor.position.set(0, -0.05, -0.3);
  group.add(floor);
  return group;
}

function inlet(): THREE.Group {
  // Колектор від міської мережі (зліва) до другого насоса
  const header = cylinder('inlet_header', 0.085, 5, 'x', [-1.1, SHAFT_Y, INLET_Z], COLORS.pipe);
  const gauge = cylinder('inlet_gauge', 0.05, 0.03, 'z', [-1.8, SHAFT_Y + 0.2, INLET_Z + 0.02], COLORS.gauge);
  const gaugeStem = cylinder('inlet_gauge_stem', 0.01, 0.12, 'y', [-1.8, SHAFT_Y + 0.12, INLET_Z], COLORS.pipe);
  return component('inlet', header, gaugeStem, gauge);
}

function pump(name: 'pump1' | 'pump2', x: number): THREE.Group {
  const frame = box(`${name}_frame`, 0.45, 0.12, 1.1, COLORS.frame);
  frame.position.set(0, 0.06, 0.05);

  const casing = cylinder(`${name}_casing`, 0.18, 0.25, 'z', [0, SHAFT_Y, OUTLET_Z], COLORS.pumpCasing);
  const motor = cylinder(`${name}_motor`, 0.14, 0.5, 'z', [0, SHAFT_Y, 0.15], COLORS.motor);

  // Вентилятор двигуна — окремий вузол з центром на осі вала, щоб обертати його в сцені
  const fan = new THREE.Group();
  fan.name = `${name}_fan`;
  fan.position.set(0, SHAFT_Y, 0.44);
  fan.add(cylinder(`${name}_fan_hub`, 0.04, 0.04, 'z', [0, 0, 0], COLORS.fan));
  for (let i = 0; i < 4; i++) {
    const blade = box(`${name}_fan_blade${i + 1}`, 0.04, 0.24, 0.01, COLORS.fan);
    blade.rotation.z = (i * Math.PI) / 4;
    fan.add(blade);
  }

  // Всмоктувальна труба від вхідного колектора до корпусу
  const suctionStart = INLET_Z;
  const suctionEnd = OUTLET_Z - 0.125;
  const suction = cylinder(
    `${name}_suction`, 0.055, suctionEnd - suctionStart, 'z',
    [0, SHAFT_Y, (suctionStart + suctionEnd) / 2], COLORS.pipe,
  );

  // Напірна труба від корпусу вгору до напірного колектора, на ній зворотний клапан
  const dischargeStart = SHAFT_Y + 0.18;
  const discharge = cylinder(
    `${name}_discharge`, 0.055, OUTLET_Y - dischargeStart, 'y',
    [0, (OUTLET_Y + dischargeStart) / 2, OUTLET_Z], COLORS.pipe,
  );
  const valve = box(`${name}_valve`, 0.16, 0.12, 0.16, COLORS.valve);
  valve.position.set(0, 1.05, OUTLET_Z);

  const group = component(name, frame, casing, motor, fan, suction, discharge, valve);
  group.position.x = x;
  return group;
}

function outlet(): THREE.Group {
  // Колектор від першого насоса вправо, до виходу в мережу кварталу
  const header = cylinder('outlet_header', 0.085, 4.4, 'x', [1.4, OUTLET_Y, OUTLET_Z], COLORS.pipe);
  const gaugeStem = cylinder('outlet_gauge_stem', 0.01, 0.12, 'y', [1.5, OUTLET_Y + 0.12, OUTLET_Z], COLORS.pipe);
  const gauge = cylinder('outlet_gauge', 0.05, 0.03, 'z', [1.5, OUTLET_Y + 0.2, OUTLET_Z + 0.02], COLORS.gauge);
  const flowmeter = cylinder('outlet_flowmeter', 0.13, 0.3, 'x', [3.0, OUTLET_Y, OUTLET_Z], COLORS.flowmeter);

  // Мембранний гідроакумулятор під колектором
  const tank = cylinder('outlet_tank', 0.3, 1.2, 'y', [2.2, 0.7, OUTLET_Z], COLORS.tank);
  const tankPipe = cylinder('outlet_tank_pipe', 0.04, 0.3, 'y', [2.2, 1.45, OUTLET_Z], COLORS.pipe);

  return component('outlet', header, gaugeStem, gauge, flowmeter, tank, tankPipe);
}

function cabinet(): THREE.Group {
  const body = box('cabinet_body', 0.8, 1.8, 0.4, COLORS.cabinet);
  body.position.set(0, 0.9, 0);
  const screen = box('cabinet_screen', 0.4, 0.25, 0.02, COLORS.screen);
  screen.position.set(0, 1.3, 0.21);
  const lamp = part('cabinet_lamp', new THREE.SphereGeometry(0.04, 16, 16), COLORS.lamp);
  lamp.position.set(0, 1.6, 0.21);

  const group = component('cabinet', body, screen, lamp);
  group.position.set(-2.8, 0, 0.9);
  return group;
}

function station(): THREE.Group {
  const pumpUnit = component('pump-unit', pump('pump1', -0.8), pump('pump2', 0.8));
  return component('station', building(), inlet(), pumpUnit, outlet(), cabinet());
}

// ---------- Експорт ----------

/**
 * GLTFExporter розрахований на браузер і читає дані через FileReader, якого немає в Node.
 * Мінімальна заміна: лише readAsArrayBuffer, якого достатньо для бінарного .glb.
 */
class NodeFileReader {
  result: ArrayBuffer | null = null;
  onloadend: (() => void) | null = null;

  readAsArrayBuffer(blob: Blob): void {
    void blob.arrayBuffer().then((buffer) => {
      this.result = buffer;
      this.onloadend?.();
    });
  }
}
Object.assign(globalThis, { FileReader: NodeFileReader });

function printTree(node: THREE.Object3D, indent = ''): void {
  const thing = typeof node.userData['thingId'] === 'string' ? `  → ${node.userData['thingId']}` : '';
  console.log(`${indent}${node.name}${thing}`);
  for (const child of node.children) {
    if (child.children.length > 0 || child.userData['thingId'] !== undefined) printTree(child, `${indent}  `);
  }
}

const model = station();
const glb = await new GLTFExporter().parseAsync(model, { binary: true });
if (!(glb instanceof ArrayBuffer)) throw new Error('Очікувався бінарний glTF');

await mkdir(OUTPUT_DIR, { recursive: true });
await writeFile(OUTPUT_FILE, Buffer.from(glb));

let meshes = 0;
let triangles = 0;
model.traverse((node) => {
  if (node instanceof THREE.Mesh) {
    meshes++;
    const geometry = node.geometry as THREE.BufferGeometry;
    triangles += (geometry.index?.count ?? geometry.attributes['position']!.count) / 3;
  }
});

console.log('Структура моделі (вузли з дочірніми елементами):');
printTree(model);
console.log(`\nМешів: ${meshes}, трикутників: ${triangles}`);
console.log(`Збережено ${OUTPUT_FILE} (${(glb.byteLength / 1024).toFixed(1)} КБ)`);
