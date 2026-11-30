import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  createCylinderCrossGeometry,
  DEFAULT_OUTER_RADIUS_RATIO,
  DEFAULT_QUADRANT_SEGMENTS,
} from "./cylinderCrossGeometry";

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

describe("createCylinderCrossGeometry", () => {
  it("builds a watertight genus-0 union of three orthogonal cylinders resting flat on y = 0", () => {
    const size = 0.66;
    const half = size / 2;
    const outerRadius = half * DEFAULT_OUTER_RADIUS_RATIO;
    const geometry = createCylinderCrossGeometry(size);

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

    // Every vertex lies inside at least one of the three orthogonal cylinders
    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const center = new THREE.Vector3(0, half, 0);
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
      v.fromBufferAttribute(position, i).sub(center);
      const minRadial = Math.min(
        Math.hypot(v.y, v.z),
        Math.hypot(v.x, v.z),
        Math.hypot(v.x, v.y),
      );
      expect(minRadial).toBeLessThanOrEqual(outerRadius + 1e-5);

      n.fromBufferAttribute(normal, i);
      expect(n.length()).toBeCloseTo(1);
      expect(n.dot(v)).toBeGreaterThan(0);
    }

    // EdgesGeometry emits: 6 circular end rims + 12 exterior cylinder-intersection saddle curves
    const edges = new THREE.EdgesGeometry(geometry, 24);
    const expectedEdges =
      6 * 4 * DEFAULT_QUADRANT_SEGMENTS + 12 * DEFAULT_QUADRANT_SEGMENTS;
    expect(edges.getAttribute("position").count / 2).toBe(expectedEdges);

    edges.dispose();
    geometry.dispose();
  });

  it("builds a watertight genus-5 hollow 6-way pipe cross when hollow", () => {
    const size = 0.66;
    const solid = createCylinderCrossGeometry(size, { hollow: false });
    const hollow = createCylinderCrossGeometry(size, { hollow: true });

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

    // Euler characteristic for 6 hollow arms joining a central cavity (genus 5): V - E + F = -8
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

    // EdgesGeometry emits: 6 outer rims + 6 hole rims + 12 exterior saddle curves + 12 interior bore arches
    const edges = new THREE.EdgesGeometry(hollow, 24);
    const expectedEdges =
      6 * 4 * DEFAULT_QUADRANT_SEGMENTS +
      6 * 4 * DEFAULT_QUADRANT_SEGMENTS +
      12 * DEFAULT_QUADRANT_SEGMENTS +
      12 * DEFAULT_QUADRANT_SEGMENTS;
    expect(edges.getAttribute("position").count / 2).toBe(expectedEdges);

    edges.dispose();
    solid.dispose();
    hollow.dispose();
  });

  it("rejects invalid geometry parameters", () => {
    expect(() => createCylinderCrossGeometry(0)).toThrow();
    expect(() => createCylinderCrossGeometry(1, { outerRadiusRatio: 0 })).toThrow();
    expect(() => createCylinderCrossGeometry(1, { outerRadiusRatio: 1 })).toThrow();
    expect(() => createCylinderCrossGeometry(1, { hollow: true, innerRadiusRatio: 0 })).toThrow();
    expect(() => createCylinderCrossGeometry(1, { hollow: true, innerRadiusRatio: 1 })).toThrow();
  });
});
