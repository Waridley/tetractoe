import * as THREE from "three";

export interface OrbitCameraBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface OrbitCameraOptions {
  minFov?: number;
  maxFov?: number;
  minPolarAngle?: number;
  maxPolarAngle?: number;
  rotateSpeed?: number;
  panSpeed?: number;
  targetHeight?: number;
  bounds?: OrbitCameraBounds;
}

const EPSILON = 1e-6;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Maintains an orbit camera around a movable target. Rotation, panning and
 * zooming update the camera immediately so the renderer can draw the next
 * frame without an extra animation step.
 */
export class OrbitCameraController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly target = new THREE.Vector3();
  private readonly targetHeight: number;
  private readonly minTargetX: number;
  private readonly maxTargetX: number;
  private readonly minTargetZ: number;
  private readonly maxTargetZ: number;
  private minFov: number;
  private maxFov: number;
  private readonly minPolarAngle: number;
  private readonly maxPolarAngle: number;
  private readonly rotateSpeed: number;
  private readonly panSpeed: number;

  private radius: number;
  private polar: number;
  private azimuth: number;
  private initialFov: number;
  private readonly initialRadius: number;
  private readonly initialPolar: number;
  private readonly initialAzimuth: number;

  constructor(camera: THREE.PerspectiveCamera, options: OrbitCameraOptions = {}) {
    this.camera = camera;
    this.targetHeight = options.targetHeight ?? 0;
    this.minTargetX = options.bounds?.minX ?? Number.NEGATIVE_INFINITY;
    this.maxTargetX = options.bounds?.maxX ?? Number.POSITIVE_INFINITY;
    this.minTargetZ = options.bounds?.minZ ?? Number.NEGATIVE_INFINITY;
    this.maxTargetZ = options.bounds?.maxZ ?? Number.POSITIVE_INFINITY;
    this.minFov = options.minFov ?? 10;
    this.maxFov = options.maxFov ?? 75;
    this.minPolarAngle = options.minPolarAngle ?? 0.14;
    this.maxPolarAngle = options.maxPolarAngle ?? Math.PI / 2 - 0.06;
    this.rotateSpeed = options.rotateSpeed ?? 1;
    this.panSpeed = options.panSpeed ?? 1;

    this.target.set(0, this.targetHeight, 0);
    const offset = camera.position.clone().sub(this.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    this.radius = spherical.radius;
    this.polar = clamp(spherical.phi, this.minPolarAngle, this.maxPolarAngle);
    this.azimuth = spherical.theta;
    this.camera.fov = clamp(camera.fov, this.minFov, this.maxFov);
    this.initialFov = this.camera.fov;
    this.initialRadius = this.radius;
    this.initialPolar = this.polar;
    this.initialAzimuth = this.azimuth;

    this.apply();
  }

  apply(): void {
    this.camera.position
      .setFromSphericalCoords(this.radius, this.polar, this.azimuth)
      .add(this.target);
    this.camera.lookAt(this.target);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  /**
   * Update the field-of-view zoom limits and default for the current frame.
   * Zoom is expressed through the vertical FOV so the board keeps its
   * perspective while the camera stays outside the board.
   */
  updateFovRange(minFov: number, maxFov: number, defaultFov: number): boolean {
    const relativeZoom = this.camera.fov / this.initialFov;
    this.minFov = Math.min(minFov, maxFov);
    this.maxFov = Math.max(minFov, maxFov);
    this.initialFov = clamp(defaultFov, this.minFov, this.maxFov);

    const nextFov = clamp(relativeZoom * this.initialFov, this.minFov, this.maxFov);
    const changed = nextFov !== this.camera.fov;
    this.camera.fov = nextFov;
    this.apply();
    return changed;
  }

  rotate(deltaX: number, deltaY: number, viewportHeight: number): boolean {
    if (deltaX === 0 && deltaY === 0) {
      return false;
    }

    const scale = (2 * Math.PI) / Math.max(1, viewportHeight);

    this.azimuth = THREE.MathUtils.euclideanModulo(
      this.azimuth - deltaX * scale * this.rotateSpeed,
      Math.PI * 2,
    );
    this.polar = clamp(
      this.polar - deltaY * scale * this.rotateSpeed,
      this.minPolarAngle,
      this.maxPolarAngle,
    );

    this.apply();
    return true;
  }

  pan(deltaX: number, deltaY: number, viewportHeight: number): boolean {
    if (deltaX === 0 && deltaY === 0) {
      return false;
    }

    const targetDistance =
      this.radius * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const scale =
      (2 * targetDistance * this.panSpeed) / Math.max(1, viewportHeight);

    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    right.y = 0;
    right.normalize();

    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const upOnPlane = new THREE.Vector3(up.x, 0, up.z);
    if (upOnPlane.lengthSq() < 1e-8) {
      upOnPlane.set(-right.z, 0, right.x);
    } else {
      upOnPlane.normalize();
    }

    const moveX = -deltaX * scale * right.x + deltaY * scale * upOnPlane.x;
    const moveZ = -deltaX * scale * right.z + deltaY * scale * upOnPlane.z;

    const nextTargetX = clamp(this.target.x + moveX, this.minTargetX, this.maxTargetX);
    const nextTargetZ = clamp(this.target.z + moveZ, this.minTargetZ, this.maxTargetZ);

    if (nextTargetX === this.target.x && nextTargetZ === this.target.z) {
      return false;
    }

    this.target.set(nextTargetX, this.targetHeight, nextTargetZ);
    this.apply();
    return true;
  }

  /** Centers the orbit target on a board position, clamped to the pan bounds. */
  focus(x: number, z: number): boolean {
    const nextTargetX = clamp(x, this.minTargetX, this.maxTargetX);
    const nextTargetZ = clamp(z, this.minTargetZ, this.maxTargetZ);

    if (
      Math.abs(nextTargetX - this.target.x) <= EPSILON &&
      Math.abs(nextTargetZ - this.target.z) <= EPSILON
    ) {
      return false;
    }

    this.target.set(nextTargetX, this.targetHeight, nextTargetZ);
    this.apply();
    return true;
  }

  zoom(factor: number): boolean {
    if (!Number.isFinite(factor) || factor === 1) {
      return false;
    }

    const nextFov = clamp(this.camera.fov * factor, this.minFov, this.maxFov);
    if (nextFov === this.camera.fov) {
      return false;
    }

    this.camera.fov = nextFov;
    this.apply();
    return true;
  }

  /**
   * Whether the camera still sits at the transform it was constructed with.
   */
  isAtDefault(): boolean {
    const azimuthDelta = Math.abs(
      THREE.MathUtils.euclideanModulo(
        this.azimuth - this.initialAzimuth,
        Math.PI * 2,
      ),
    );

    return (
      Math.abs(this.target.x) <= EPSILON &&
      Math.abs(this.target.z) <= EPSILON &&
      Math.abs(this.radius - this.initialRadius) <= EPSILON &&
      Math.abs(this.camera.fov - this.initialFov) <= EPSILON &&
      Math.abs(this.polar - this.initialPolar) <= EPSILON &&
      Math.min(azimuthDelta, Math.PI * 2 - azimuthDelta) <= EPSILON
    );
  }

  /**
   * Restores the transform the camera was constructed with. Returns whether
   * anything changed.
   */
  reset(): boolean {
    if (this.isAtDefault()) {
      return false;
    }

    this.target.set(0, this.targetHeight, 0);
    this.radius = this.initialRadius;
    this.polar = this.initialPolar;
    this.azimuth = this.initialAzimuth;
    this.camera.fov = this.initialFov;
    this.apply();
    return true;
  }

  getTarget(): THREE.Vector3 {
    return this.target.clone();
  }

  getRadius(): number {
    return this.radius;
  }

  getFov(): number {
    return this.camera.fov;
  }

  getPolarAngle(): number {
    return this.polar;
  }

  getMinPolarAngle(): number {
    return this.minPolarAngle;
  }

  getMaxPolarAngle(): number {
    return this.maxPolarAngle;
  }
}
