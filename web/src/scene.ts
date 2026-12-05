/**
 * 3D-сцена: рендерер, освітлення, камера з керуванням мишею та плавним фокусуванням на елементі.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const BACKGROUND = 0xeef1f4;
const FOCUS_DURATION_S = 0.6;

/** Загальний вигляд: камера спереду-справа над станцією */
const OVERVIEW = {
  position: new THREE.Vector3(4.5, 3.5, 6),
  target: new THREE.Vector3(0, 0.8, -0.3),
};

const SELECTION_EMISSIVE = new THREE.Color(0x2f6db5).multiplyScalar(0.35);

interface CameraMove {
  fromPosition: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toPosition: THREE.Vector3;
  toTarget: THREE.Vector3;
  elapsed: number;
}

export class StationScene {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;

  private readonly timer = new THREE.Timer();
  private readonly raycaster = new THREE.Raycaster();
  private readonly frameCallbacks: ((dt: number) => void)[] = [];
  private cameraMove: CameraMove | null = null;
  private selected: THREE.Object3D | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene.background = new THREE.Color(BACKGROUND);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    this.camera.position.copy(OVERVIEW.position);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.copy(OVERVIEW.target);
    this.controls.enableDamping = true;
    this.controls.minDistance = 1;
    this.controls.maxDistance = 20;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.05; // не опускатись під підлогу

    this.addLights();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.timer.connect(document); // пауза, коли вкладка прихована
    this.renderer.setAnimationLoop((time) => this.frame(time));
  }

  /** Розсіяне світло від неба й підлоги + «сонце» з тінями */
  private addLights(): void {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8d9399, 1.5));

    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(4, 8, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5 });
    this.scene.add(sun);
  }

  /** Виклик на кожному кадрі (для анімацій), dt — секунди від попереднього кадру */
  onFrame(callback: (dt: number) => void): void {
    this.frameCallbacks.push(callback);
  }

  /** Меш під курсором миші або null */
  pick(event: MouseEvent): THREE.Object3D | null {
    const rect = this.canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(pointer, this.camera);
    const hit = this.raycaster.intersectObjects(this.scene.children, true)[0];
    return hit?.object ?? null;
  }

  /** Плавно навести камеру на об’єкт, зберігши напрямок погляду */
  focusOn(object: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(object);
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getBoundingSphere(new THREE.Sphere()).radius;

    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const distance = Math.max(radius / Math.sin(fov / 2), this.controls.minDistance) * 1.3;
    const direction = this.camera.position.clone().sub(this.controls.target).normalize();

    this.moveCamera(center.clone().add(direction.multiplyScalar(distance)), center);
  }

  resetView(): void {
    this.moveCamera(OVERVIEW.position.clone(), OVERVIEW.target.clone());
  }

  /** Підсвітити обраний елемент (null — зняти виділення) */
  select(object: THREE.Object3D | null): void {
    if (this.selected) setEmissive(this.selected, new THREE.Color(0x000000));
    this.selected = object;
    if (object) setEmissive(object, SELECTION_EMISSIVE);
  }

  private moveCamera(toPosition: THREE.Vector3, toTarget: THREE.Vector3): void {
    this.cameraMove = {
      fromPosition: this.camera.position.clone(),
      fromTarget: this.controls.target.clone(),
      toPosition,
      toTarget,
      elapsed: 0,
    };
  }

  private frame(time: number): void {
    this.timer.update(time);
    const dt = this.timer.getDelta();

    if (this.cameraMove) {
      const move = this.cameraMove;
      move.elapsed += dt;
      const t = Math.min(move.elapsed / FOCUS_DURATION_S, 1);
      const k = t * t * (3 - 2 * t); // плавний старт і зупинка
      this.camera.position.lerpVectors(move.fromPosition, move.toPosition, k);
      this.controls.target.lerpVectors(move.fromTarget, move.toTarget, k);
      if (t === 1) this.cameraMove = null;
    }

    for (const callback of this.frameCallbacks) callback(dt);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }
}

function setEmissive(object: THREE.Object3D, color: THREE.Color): void {
  object.traverse((node) => {
    if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) {
      node.material.emissive.copy(color);
    }
  });
}
