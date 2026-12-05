/**
 * Завантаження 3D-моделі станції та пошук її елементів.
 *
 * Модель згенеровано скриптом scripts/build-model.ts. Вузли складових мають імена двійників
 * (pump1, outlet, …) і userData.thingId — за ними сцена прив’язує дані до елементів.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const MODEL_URL = '/models/station.glb';

/** Складові станції, які можна обрати на сцені */
export const COMPONENTS = ['inlet', 'pump1', 'pump2', 'outlet', 'cabinet'] as const;
export type ComponentName = (typeof COMPONENTS)[number];

export const COMPONENT_TITLES: Record<ComponentName, string> = {
  inlet: 'Вхідний вузол',
  pump1: 'Насос 1',
  pump2: 'Насос 2',
  outlet: 'Вихідний вузол',
  cabinet: 'Шафа керування',
};

export interface StationModel {
  root: THREE.Object3D;
  components: Record<ComponentName, THREE.Object3D>;
}

export async function loadStationModel(): Promise<StationModel> {
  const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
  const root = gltf.scene;

  root.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      node.castShadow = true;
      node.receiveShadow = true;
    }
  });

  const components = {} as Record<ComponentName, THREE.Object3D>;
  for (const name of COMPONENTS) {
    const node = root.getObjectByName(name);
    if (!node) throw new Error(`У моделі немає вузла ${name}`);
    components[name] = node;
  }
  return { root, components };
}

/** Складова станції, до якої належить меш (піднімаємось деревом до вузла з іменем складової) */
export function findComponent(object: THREE.Object3D): ComponentName | null {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if ((COMPONENTS as readonly string[]).includes(node.name)) return node.name as ComponentName;
  }
  return null;
}
