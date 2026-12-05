/**
 * Спливна панель над обраним елементом сцени з його поточними показниками.
 * Це HTML-елемент, прив’язаний до точки в 3D (CSS2DObject): панель рухається разом з елементом
 * при обертанні камери.
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { formatReading, type Reading } from './bindings.ts';
import { LEVEL_TITLES, type ComponentStatus } from './status.ts';

export interface PopupContent {
  title: string;
  status: ComponentStatus;
  readings: { reading: Reading; value: unknown }[];
}

export class Popup {
  private readonly element = document.createElement('div');
  private readonly label = new CSS2DObject(this.element);

  constructor() {
    this.element.className = 'popup';
    this.label.center.set(0.5, 1); // нижній край панелі — над елементом
  }

  /** Показати панель над об’єктом (null — сховати) */
  attach(object: THREE.Object3D | null): void {
    this.label.removeFromParent();
    if (!object) return;

    // Точка над верхньою гранню елемента. Панель кріпиться до батьківського вузла,
    // щоб не тремтіти разом із насосом при вібрації
    const box = new THREE.Box3().setFromObject(object);
    const top = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y + 0.1, (box.min.z + box.max.z) / 2);
    const parent = object.parent ?? object;
    parent.add(this.label);
    this.label.position.copy(parent.worldToLocal(top));
  }

  render(content: PopupContent): void {
    const { title, status, readings } = content;
    const rows = readings
      .map(({ reading, value }) => `<tr><td>${reading.label}</td><td>${formatReading(reading, value)}</td></tr>`)
      .join('');
    const reasons = status.reasons.map((reason) => `<li>${reason}</li>`).join('');

    this.element.innerHTML = `
      <div class="popup-header">
        <strong>${title}</strong>
        <span class="badge" data-level="${status.level}">${LEVEL_TITLES[status.level]}</span>
      </div>
      ${reasons ? `<ul class="reasons">${reasons}</ul>` : ''}
      <table class="readings">${rows}</table>`;
  }
}
