import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { OrbitCameraController } from "./cameraController";

function createCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  camera.position.set(0.3, 7.25, 6.75);
  camera.lookAt(0, 0, 0);
  return camera;
}

function distanceFromTarget(camera: THREE.PerspectiveCamera, target: THREE.Vector3): number {
  return camera.position.clone().sub(target).length();
}

describe("OrbitCameraController", () => {
  it("starts from the camera's existing orbit position", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    expect(controller.getRadius()).toBeCloseTo(camera.position.length());
    expect(controller.getTarget().distanceTo(new THREE.Vector3(0, 0, 0))).toBeCloseTo(0);
  });

  it("rotates without changing the distance to the target", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });
    const before = camera.position.clone();
    const target = controller.getTarget();
    const radiusBefore = distanceFromTarget(camera, target);

    expect(controller.rotate(120, 40, 500)).toBe(true);

    expect(camera.position.equals(before)).toBe(false);
    expect(distanceFromTarget(camera, target)).toBeCloseTo(radiusBefore);
  });

  it("clamps rotation to stay above the board", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.2,
      maxPolarAngle: 1.4,
    });

    for (let i = 0; i < 20; i += 1) {
      controller.rotate(0, -500, 500);
    }

    const upward = new THREE.Vector3(0, 1, 0);
    const direction = camera.position.clone().sub(controller.getTarget()).normalize();
    const polar = Math.acos(THREE.MathUtils.clamp(direction.dot(upward), -1, 1));

    expect(polar).toBeGreaterThanOrEqual(0.2 - 1e-6);
    expect(polar).toBeLessThanOrEqual(1.4 + 1e-6);
    expect(controller.getMinPolarAngle()).toBe(0.2);
    expect(controller.getMaxPolarAngle()).toBe(1.4);
  });

  it("uses the supplied focal plane height", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      targetHeight: 0.39,
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    expect(controller.getTarget().y).toBeCloseTo(0.39);
    expect(camera.position.y).toBeCloseTo(7.25);
  });

  it("pans the camera and target together in the focal plane", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      targetHeight: 0.39,
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });
    const targetBefore = controller.getTarget();
    const cameraBefore = camera.position.clone();
    const radiusBefore = distanceFromTarget(camera, targetBefore);

    expect(controller.pan(60, 30, 500)).toBe(true);

    const targetAfter = controller.getTarget();
    const cameraMove = camera.position.clone().sub(cameraBefore);
    const targetMove = targetAfter.clone().sub(targetBefore);

    expect(cameraMove.length()).toBeGreaterThan(0);
    expect(cameraMove.distanceTo(targetMove)).toBeCloseTo(0);
    expect(targetMove.y).toBeCloseTo(0);
    expect(targetAfter.y).toBeCloseTo(0.39);
    expect(distanceFromTarget(camera, targetAfter)).toBeCloseTo(radiusBefore);
  });

  it("clamps the focal point within the board bounds", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      targetHeight: 0.39,
      bounds: { minX: -2.47, maxX: 2.47, minZ: -2.47, maxZ: 2.47 },
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    controller.pan(1000, 1000, 500);
    let target = controller.getTarget();
    expect(target.x).toBeLessThanOrEqual(2.47 + 1e-9);
    expect(target.x).toBeGreaterThanOrEqual(-2.47 - 1e-9);
    expect(target.z).toBeLessThanOrEqual(2.47 + 1e-9);
    expect(target.z).toBeGreaterThanOrEqual(-2.47 - 1e-9);
    expect(target.y).toBeCloseTo(0.39);

    controller.pan(-2000, -2000, 500);
    target = controller.getTarget();
    expect(target.x).toBeLessThanOrEqual(2.47 + 1e-9);
    expect(target.x).toBeGreaterThanOrEqual(-2.47 - 1e-9);
    expect(target.z).toBeLessThanOrEqual(2.47 + 1e-9);
    expect(target.z).toBeGreaterThanOrEqual(-2.47 - 1e-9);
    expect(target.y).toBeCloseTo(0.39);
  });

  it("focuses the orbit target on a board position within the pan bounds", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      targetHeight: 0.39,
      bounds: { minX: -2, maxX: 2, minZ: -1, maxZ: 1 },
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    expect(controller.focus(1.5, -0.5)).toBe(true);
    let target = controller.getTarget();
    expect(target.x).toBeCloseTo(1.5);
    expect(target.z).toBeCloseTo(-0.5);
    expect(target.y).toBeCloseTo(0.39);

    expect(controller.focus(5, 5)).toBe(true);
    target = controller.getTarget();
    expect(target.x).toBe(2);
    expect(target.z).toBe(1);
    expect(controller.focus(2, 1)).toBe(false);
  });

  it("zooms in and out while respecting field-of-view limits", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minFov: 10,
      maxFov: 50,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    const fovBefore = controller.getFov();
    expect(controller.zoom(0.8)).toBe(true);
    expect(controller.getFov()).toBeLessThan(fovBefore);
    expect(camera.projectionMatrix.elements[5]).not.toBe(0);

    controller.zoom(0.01);
    expect(controller.getFov()).toBe(10);

    controller.zoom(100);
    expect(controller.getFov()).toBe(50);

    expect(controller.zoom(1)).toBe(false);
  });

  it("keeps the same relative zoom when the default field of view changes", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minFov: 10,
      maxFov: 50,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    controller.zoom(0.5);
    const zoomedFov = controller.getFov();

    controller.updateFovRange(5, 25, 17.5);
    expect(controller.getFov()).toBeCloseTo(zoomedFov / 2);
    expect(controller.isAtDefault()).toBe(false);

    controller.reset();
    expect(controller.getFov()).toBeCloseTo(17.5);
    expect(controller.isAtDefault()).toBe(true);
  });

  it("reports whether the camera sits at its starting transform", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    expect(controller.isAtDefault()).toBe(true);

    controller.rotate(120, 40, 500);
    expect(controller.isAtDefault()).toBe(false);

    controller.rotate(-120, -40, 500);
    expect(controller.isAtDefault()).toBe(true);
  });

  it("restores the starting transform on reset", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      targetHeight: 0.39,
      bounds: { minX: -2.47, maxX: 2.47, minZ: -2.47, maxZ: 2.47 },
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });
    const initialTarget = controller.getTarget();
    const initialPosition = camera.position.clone();

    controller.rotate(-620, 95, 500);
    controller.pan(140, -70, 500);
    controller.zoom(0.6);
    expect(controller.isAtDefault()).toBe(false);

    expect(controller.reset()).toBe(true);

    expect(controller.isAtDefault()).toBe(true);
    expect(controller.getTarget().distanceTo(initialTarget)).toBeLessThan(1e-6);
    expect(camera.position.distanceTo(initialPosition)).toBeLessThan(1e-6);
    expect(controller.reset()).toBe(false);
  });

  it("treats a full rotation back to the start as unchanged", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minFov: 5,
      maxFov: 75,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    // Rotating a full lap wraps the azimuth back onto the starting angle.
    controller.rotate(500, 0, 500);
    expect(controller.isAtDefault()).toBe(true);
  });
});
