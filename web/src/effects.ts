/**
 * Відображення стану на 3D-моделі:
 * - кольорове кодування елементів за рівнем (норма — власні кольори моделі, попередження — жовтий,
 *   аварія — червоний, що пульсує, немає даних — сірий);
 * - обертання вентиляторів двигунів пропорційно до обертів насоса;
 * - тремтіння насоса при підвищеній вібрації;
 * - сигнальна лампа на шафі керування показує загальний стан станції (при аварії блимає);
 * - обраний елемент підсвічується синім (лише коли він у нормі, щоб не спотворювати колір тривоги).
 */
import * as THREE from 'three';
import type { ComponentName, StationModel } from './model.ts';
import type { Level } from './status.ts';

const LEVEL_COLORS: Record<Exclude<Level, 'normal'>, THREE.Color> = {
  warning: new THREE.Color(0xf0b429),
  alarm: new THREE.Color(0xe12d39),
  unknown: new THREE.Color(0xb8c2cc),
};
const LAMP_COLORS: Record<Level, THREE.Color> = {
  normal: new THREE.Color(0x27ab83),
  warning: LEVEL_COLORS.warning,
  alarm: LEVEL_COLORS.alarm,
  unknown: new THREE.Color(0x7b8794),
};

/** Обертання вентилятора на сцені сповільнене: 2900 об/хв ≈ 1,5 об/с, інакше око не встигає */
const FAN_VISUAL_FACTOR = 0.03;
/** Амплітуда тремтіння насоса, м на 1 мм/с вібрації */
const SHAKE_PER_VIBRATION = 0.002;
const PULSE_HZ = 1.5;
const SELECTION_EMISSIVE = new THREE.Color(0x2f6db5).multiplyScalar(0.35);
const NO_EMISSIVE = new THREE.Color(0x000000);

type PumpName = 'pump1' | 'pump2';

interface PumpMotion {
  fan: THREE.Object3D;
  group: THREE.Object3D;
  basePosition: THREE.Vector3;
  targetRpm: number;
  rpm: number;
  shake: number;
}

export class StationEffects {
  private readonly levels = new Map<ComponentName, Level>();
  private readonly meshes = new Map<ComponentName, THREE.Mesh[]>();
  private readonly baseColors = new Map<THREE.Mesh, THREE.Color>();
  private readonly pumps: Record<PumpName, PumpMotion>;
  private readonly lamp: THREE.Mesh;
  private stationLevel: Level = 'unknown';
  private selected: ComponentName | null = null;
  private time = 0;

  constructor(model: StationModel) {
    for (const [name, node] of Object.entries(model.components) as [ComponentName, THREE.Object3D][]) {
      const list: THREE.Mesh[] = [];
      node.traverse((child) => {
        if (child instanceof THREE.Mesh && child.name !== 'cabinet_lamp') {
          list.push(child);
          this.baseColors.set(child, material(child).color.clone());
        }
      });
      this.meshes.set(name, list);
    }

    this.lamp = model.root.getObjectByName('cabinet_lamp') as THREE.Mesh;
    this.pumps = { pump1: this.pumpMotion(model, 'pump1'), pump2: this.pumpMotion(model, 'pump2') };
  }

  setLevel(name: ComponentName, level: Level): void {
    this.levels.set(name, level);
  }

  select(name: ComponentName | null): void {
    this.selected = name;
  }

  /** Загальний стан станції — колір сигнальної лампи */
  setStationLevel(level: Level): void {
    this.stationLevel = level;
  }

  /** Обороти (для вентилятора) і вібрація (для тремтіння; 0 — не тремтить) */
  setPumpMotion(name: PumpName, rpm: number, shakeVibration: number): void {
    this.pumps[name].targetRpm = rpm;
    this.pumps[name].shake = shakeVibration * SHAKE_PER_VIBRATION;
  }

  /** Викликається на кожному кадрі */
  update(dt: number): void {
    this.time += dt;
    const pulse = (Math.sin(this.time * 2 * Math.PI * PULSE_HZ) + 1) / 2; // 0…1

    for (const [name, meshes] of this.meshes) {
      const level = this.levels.get(name) ?? 'unknown';
      const highlighted = name === this.selected && (level === 'normal' || level === 'unknown');
      for (const mesh of meshes) {
        const base = this.baseColors.get(mesh)!;
        const color = material(mesh).color;
        material(mesh).emissive.copy(highlighted ? SELECTION_EMISSIVE : NO_EMISSIVE);
        if (level === 'normal') color.copy(base);
        else if (level === 'alarm') color.copy(base).lerp(LEVEL_COLORS.alarm, 0.5 + 0.5 * pulse);
        else color.copy(base).lerp(LEVEL_COLORS[level], 0.8);
      }
    }

    const lamp = material(this.lamp);
    const lampOn = this.stationLevel !== 'alarm' || pulse > 0.5;
    lamp.color.copy(LAMP_COLORS[this.stationLevel]);
    lamp.emissive.copy(LAMP_COLORS[this.stationLevel]).multiplyScalar(lampOn ? 0.8 : 0);

    for (const pump of Object.values(this.pumps)) {
      pump.rpm += (pump.targetRpm - pump.rpm) * Math.min(1, dt * 2); // плавний розгін і зупинка
      pump.fan.rotation.z -= (pump.rpm / 60) * 2 * Math.PI * FAN_VISUAL_FACTOR * dt;

      pump.group.position.copy(pump.basePosition);
      if (pump.shake > 0) {
        pump.group.position.x += (Math.random() - 0.5) * pump.shake;
        pump.group.position.y += (Math.random() - 0.5) * pump.shake * 0.5;
      }
    }
  }

  private pumpMotion(model: StationModel, name: PumpName): PumpMotion {
    const group = model.components[name];
    return {
      group,
      fan: group.getObjectByName(`${name}_fan`)!,
      basePosition: group.position.clone(),
      targetRpm: 0,
      rpm: 0,
      shake: 0,
    };
  }
}

function material(mesh: THREE.Mesh): THREE.MeshStandardMaterial {
  return mesh.material as THREE.MeshStandardMaterial;
}
