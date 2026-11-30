import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  createRoundedCubeGeometry,
  DEFAULT_QUADRANT_SEGMENTS,
  DEFAULT_SPHERE_RADIUS_RATIO,
} from "./roundedCubeGeometry";

function vertexKey(vector: THREE.Vector3): string {
  return `${Math.round(vector.x * 1e5)},${Math.round(vector.y * 1e5)},${Math.round(vector.z * 1e5)}`;
}

function collectTopology(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute("position");
  const vertices = new Set<string>();
  const directedEdges = new Map<string, number>();
  const undirectedEdges = new Set<string>();

  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();

  const triangleCount = position.count / 3;
  for (let i = 0; i < position.count; i += 3) {
    a.fromBufferAttribute(position, i);
    b.fromBufferAttribute(position, i + 1);
    c.fromBufferAttribute(position, i + 2);

    const keys = [vertexKey(a), vertexKey(b), vertexKey(c)];
    for (const key of keys) {
      vertices.add(key);
    }
    for (let e = 0; e < 3; e += 1) {
      const from = keys[e];
      const to = keys[(e + 1) % 3];
      const directed = `${from}->${to}`;
      directedEdges.set(directed, (directedEdges.get(directed) ?? 0) + 1);
      const undirected = from < to ? `${from}|${to}` : `${to}|${from}`;
      undirectedEdges.add(undirected);
    }
  }

  return { vertices, directedEdges, undirectedEdges, triangleCount };
}

describe("createRoundedCubeGeometry", () => {
  it("builds a watertight genus-0 cube-sphere intersection resting flat on y = 0", () => {
    const size = 0.62;
    const half = size / 2;
    const sphereRadius = half * DEFAULT_SPHERE_RADIUS_RATIO;
    const geometry = createRoundedCubeGeometry(size);

    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    expect(box.min.x).toBeCloseTo(-half);
    expect(box.max.x).toBeCloseTo(half);
    expect(box.min.y).toBeCloseTo(0);
    expect(box.max.y).toBeCloseTo(size);
    expect(box.min.z).toBeCloseTo(-half);
    expect(box.max.z).toBeCloseTo(half);

    const { vertices, directedEdges, undirectedEdges, triangleCount } = collectTopology(geometry);

    // Watertight closed 2-manifold: every directed half-edge has an exact opposite twin
    for (const [edge, count] of directedEdges.entries()) {
      expect(count).toBe(1);
      const [from, to] = edge.split("->");
      expect(directedEdges.get(`${to}->${from}`)).toBe(1);
    }

    // Euler characteristic for genus-0 closed surface: V - E + F = 2
    expect(vertices.size - undirectedEdges.size + triangleCount).toBe(2);

    // Every vertex lies inside or on both the cube [-half, half]^3 and the sphere of radius sphereRadius
    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const center = new THREE.Vector3(0, half, 0);
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
      v.fromBufferAttribute(position, i).sub(center);
      expect(Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z))).toBeLessThanOrEqual(
        half + 1e-5,
      );
      expect(v.length()).toBeLessThanOrEqual(sphereRadius + 1e-5);

      n.fromBufferAttribute(normal, i);
      expect(n.length()).toBeCloseTo(1);
      expect(n.dot(v)).toBeGreaterThan(0);
    }

    // EdgesGeometry emits exactly the 6 circular rims (6 * 4 * quadrantSegments edges)
    const edges = new THREE.EdgesGeometry(geometry, 24);
    expect(edges.getAttribute("position").count / 2).toBe(6 * 4 * DEFAULT_QUADRANT_SEGMENTS);

    edges.dispose();
    geometry.dispose();
  });

  it("builds a watertight genus-5 cross-bored cube-sphere when hollow", () => {
    const size = 0.62;
    const solid = createRoundedCubeGeometry(size, { hollow: false });
    const hollow = createRoundedCubeGeometry(size, { hollow: true });

    solid.computeBoundingBox();
    hollow.computeBoundingBox();
    expect(hollow.boundingBox!.min.distanceTo(solid.boundingBox!.min)).toBeCloseTo(0);
    expect(hollow.boundingBox!.max.distanceTo(solid.boundingBox!.max)).toBeCloseTo(0);

    const { vertices, directedEdges, undirectedEdges, triangleCount } = collectTopology(hollow);

    // Watertight closed 2-manifold
    for (const [edge, count] of directedEdges.entries()) {
      expect(count).toBe(1);
      const [from, to] = edge.split("->");
      expect(directedEdges.get(`${to}->${from}`)).toBe(1);
    }

    // Euler characteristic for 6 tunnels joining a central cavity (genus 5): V - E + F = 2 - 10 = -8
    expect(vertices.size - undirectedEdges.size + triangleCount).toBe(-8);

    // All triangles have positive area and unit normals
    const position = hollow.getAttribute("position");
    const normal = hollow.getAttribute("normal");
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();

    for (let i = 0; i < position.count; i += 3) {
      a.fromBufferAttribute(position, i);
      b.fromBufferAttribute(position, i + 1);
      c.fromBufferAttribute(position, i + 2);
      const area = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
      expect(area).toBeGreaterThan(1e-6);

      n.fromBufferAttribute(normal, i);
      expect(n.length()).toBeCloseTo(1);
    }

    // EdgesGeometry emits: 6 outer circular rims + 6 circular hole rims + 12 interior tunnel seams
    const edges = new THREE.EdgesGeometry(hollow, 24);
    const expectedEdges =
      6 * 4 * DEFAULT_QUADRANT_SEGMENTS + // 6 outer circular rims
      6 * 4 * DEFAULT_QUADRANT_SEGMENTS + // 6 hole rims
      12 * DEFAULT_QUADRANT_SEGMENTS; // 12 interior tunnel-intersection arches
    expect(edges.getAttribute("position").count / 2).toBe(expectedEdges);

    edges.dispose();
    solid.dispose();
    hollow.dispose();
  });

  it("rejects invalid geometry parameters", () => {
    expect(() => createRoundedCubeGeometry(0)).toThrow();
    expect(() => createRoundedCubeGeometry(1, { sphereRadiusRatio: 1 })).toThrow();
    expect(() => createRoundedCubeGeometry(1, { sphereRadiusRatio: 1.5 })).toThrow();
    expect(() => createRoundedCubeGeometry(1, { hollow: true, holeRadiusRatio: 0 })).toThrow();
    expect(() => createRoundedCubeGeometry(1, { hollow: true, holeRadiusRatio: 1 })).toThrow();
  });
});
