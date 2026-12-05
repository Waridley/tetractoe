import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  createSphereGeometry,
  DEFAULT_HOLE_RADIUS_RATIO,
  DEFAULT_QUARTER_SEGMENTS,
} from "./sphereGeometry";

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

describe("createSphereGeometry", () => {
  it("builds a watertight solid sphere resting flat on y = 0", () => {
    const size = 0.66;
    const half = size / 2;
    const geometry = createSphereGeometry(size);

    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    expect(box.min.x).toBeCloseTo(-half);
    expect(box.max.x).toBeCloseTo(half);
    expect(box.min.y).toBeCloseTo(0);
    expect(box.max.y).toBeCloseTo(size);
    expect(box.min.z).toBeCloseTo(-half);
    expect(box.max.z).toBeCloseTo(half);

    const { vertices, directedEdges, undirectedEdges, triangleCount } = collectTopology(geometry);

    for (const [edge, count] of directedEdges.entries()) {
      expect(count).toBe(1);
      const [from, to] = edge.split("->");
      expect(directedEdges.get(`${to}->${from}`)).toBe(1);
    }

    expect(vertices.size - undirectedEdges.size + triangleCount).toBe(2);

    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const center = new THREE.Vector3(0, half, 0);
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
      v.fromBufferAttribute(position, i).sub(center);
      expect(v.length()).toBeCloseTo(half);
      expect(v.y + half).toBeGreaterThanOrEqual(-1e-5);

      n.fromBufferAttribute(normal, i);
      expect(n.length()).toBeCloseTo(1);
      expect(n.dot(v)).toBeGreaterThan(0);
    }

    geometry.dispose();
  });

  it("builds a watertight hollow sphere with a bore through each axis", () => {
    const size = 0.66;
    const half = size / 2;
    const solid = createSphereGeometry(size, { hollow: false });
    const hollow = createSphereGeometry(size, { hollow: true });

    solid.computeBoundingBox();
    hollow.computeBoundingBox();
    expect(hollow.boundingBox!.min.distanceTo(solid.boundingBox!.min)).toBeCloseTo(0);
    expect(hollow.boundingBox!.max.distanceTo(solid.boundingBox!.max)).toBeCloseTo(0);

    const { vertices, directedEdges, undirectedEdges, triangleCount } = collectTopology(hollow);

    for (const [edge, count] of directedEdges.entries()) {
      expect(count).toBe(1);
      const [from, to] = edge.split("->");
      expect(directedEdges.get(`${to}->${from}`)).toBe(1);
    }

    // 3 intersecting bores create 6 openings; the boundary is genus 5.
    expect(vertices.size - undirectedEdges.size + triangleCount).toBe(-8);

    const position = hollow.getAttribute("position");
    const normal = hollow.getAttribute("normal");
    const center = new THREE.Vector3(0, half, 0);
    const cosAlpha = Math.sqrt(1 - DEFAULT_HOLE_RADIUS_RATIO * DEFAULT_HOLE_RADIUS_RATIO);
    const radius = half / cosAlpha;
    const boreRadius = radius * DEFAULT_HOLE_RADIUS_RATIO;

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();

    for (let i = 0; i < position.count; i += 3) {
      a.fromBufferAttribute(position, i);
      b.fromBufferAttribute(position, i + 1);
      c.fromBufferAttribute(position, i + 2);
      const area = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
      expect(area).toBeGreaterThan(1e-6);
    }

    for (let i = 0; i < position.count; i += 1) {
      v.fromBufferAttribute(position, i).sub(center);
      expect(v.length()).toBeLessThanOrEqual(radius + 1e-5);

      n.fromBufferAttribute(normal, i);
      expect(n.length()).toBeCloseTo(1);

      const radial = Math.min(
        Math.hypot(v.y, v.z),
        Math.hypot(v.x, v.z),
        Math.hypot(v.x, v.y),
      );
      expect(radial).toBeGreaterThanOrEqual(boreRadius - 1e-5);
    }

    // Six circular rims and twelve bore-junction seams.
    const edges = new THREE.EdgesGeometry(hollow, 40);
    const expectedEdges =
      6 * 8 * DEFAULT_QUARTER_SEGMENTS +
      12 * 2 * DEFAULT_QUARTER_SEGMENTS;
    expect(edges.getAttribute("position").count / 2).toBe(expectedEdges);

    edges.dispose();
    solid.dispose();
    hollow.dispose();
  });

  it("rejects invalid geometry parameters", () => {
    expect(() => createSphereGeometry(0)).toThrow();
    expect(() => createSphereGeometry(1, { hollow: true, holeRadiusRatio: 0 })).toThrow();
    expect(() =>
      createSphereGeometry(1, { hollow: true, holeRadiusRatio: 1 / Math.sqrt(3) }),
    ).toThrow();
    expect(() => createSphereGeometry(1, { quarterSegments: 0 })).toThrow();
    expect(() => createSphereGeometry(1, { edgeSegments: 0 })).toThrow();
    expect(() => createSphereGeometry(1, { rings: 0 })).toThrow();
  });
});
