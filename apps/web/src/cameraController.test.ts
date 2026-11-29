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
      minRadius: 1,
      maxRadius: 50,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    expect(controller.getRadius()).toBeCloseTo(camera.position.length());
    expect(controller.getTarget().distanceTo(new THREE.Vector3(0, 0, 0))).toBeCloseTo(0);
  });

  it("rotates without changing the distance to the target", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minRadius: 1,
      maxRadius: 50,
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
      minRadius: 1,
      maxRadius: 50,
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
  });

  it("pans the camera and target together", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minRadius: 1,
      maxRadius: 50,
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
    expect(distanceFromTarget(camera, targetAfter)).toBeCloseTo(radiusBefore);
  });

  it("zooms in and out while respecting radius limits", () => {
    const camera = createCamera();
    const controller = new OrbitCameraController(camera, {
      minRadius: 5,
      maxRadius: 12,
      minPolarAngle: 0.1,
      maxPolarAngle: Math.PI / 2,
    });

    const radiusBefore = controller.getRadius();
    expect(controller.zoom(0.8)).toBe(true);
    expect(controller.getRadius()).toBeLessThan(radiusBefore);

    controller.zoom(0.1);
    expect(controller.getRadius()).toBe(5);

    controller.zoom(10);
    expect(controller.getRadius()).toBe(12);

    expect(controller.zoom(1)).toBe(false);
  });
});
