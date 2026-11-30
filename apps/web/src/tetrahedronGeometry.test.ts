import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createTetrahedronGeometry } from "./tetrahedronGeometry";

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

describe("createTetrahedronGeometry", () => {
  it("builds a regular solid tetrahedron resting flat on y = 0 with outward normals", () => {
    const edgeLength = 0.76;
    const geometry = createTetrahedronGeometry(edgeLength);
    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");

    expect(position.count).toBe(12); // 4 faces * 3 vertices

    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    const expectedHeight = edgeLength * Math.sqrt(2 / 3);
    const expectedBaseDepth = (edgeLength * Math.sqrt(3)) / 2;

    expect(box.min.y).toBeCloseTo(0);
    expect(box.max.y).toBeCloseTo(expectedHeight);
    expect(box.min.x).toBeCloseTo(-edgeLength / 2);
    expect(box.max.x).toBeCloseTo(edgeLength / 2);
    expect(box.min.z).toBeCloseTo(-expectedBaseDepth / 2);
    expect(box.max.z).toBeCloseTo(expectedBaseDepth / 2);

    const center = new THREE.Vector3(0, expectedHeight / 4, -edgeLength / (4 * Math.sqrt(3)));
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const faceNormal = new THREE.Vector3();

    for (let i = 0; i < position.count; i += 3) {
      a.fromBufferAttribute(position, i);
      b.fromBufferAttribute(position, i + 1);
      c.fromBufferAttribute(position, i + 2);

      // All edges of every face equal edgeLength
      expect(a.distanceTo(b)).toBeCloseTo(edgeLength);
      expect(b.distanceTo(c)).toBeCloseTo(edgeLength);
      expect(c.distanceTo(a)).toBeCloseTo(edgeLength);

      // Outward normal
      faceNormal.fromBufferAttribute(normal, i);
      const centroid = a.clone().add(b).add(c).divideScalar(3);
      expect(faceNormal.dot(centroid.sub(center))).toBeGreaterThan(0);
    }

    const edges = new THREE.EdgesGeometry(geometry, 24);
    expect(edges.getAttribute("position").count / 2).toBe(6);

    edges.dispose();
    geometry.dispose();
  });

  it("builds a watertight genus-3 solidified wireframe tetrahedron when hollow", () => {
    const edgeLength = 0.76;
    const solid = createTetrahedronGeometry(edgeLength, { hollow: false });
    const hollow = createTetrahedronGeometry(edgeLength, { hollow: true });

    solid.computeBoundingBox();
    hollow.computeBoundingBox();

    // Matches the exact outer bounds of the solid tetrahedron
    expect(hollow.boundingBox!.min.distanceTo(solid.boundingBox!.min)).toBeCloseTo(0);
    expect(hollow.boundingBox!.max.distanceTo(solid.boundingBox!.max)).toBeCloseTo(0);

    // Two material groups: 24 outer triangles (72 verts) + 24 inner triangles (72 verts)
    expect(hollow.groups).toEqual([
      { start: 0, count: 72, materialIndex: 0 },
      { start: 72, count: 72, materialIndex: 1 },
    ]);

    const { vertices, directedEdges, undirectedEdges, triangleCount } = collectTopology(hollow);
    expect(vertices.size).toBe(20);
    expect(triangleCount).toBe(48);

    // Watertight closed manifold: every directed half-edge occurs once and has an opposite twin
    for (const [edge, count] of directedEdges.entries()) {
      expect(count).toBe(1);
      const [from, to] = edge.split("->");
      expect(directedEdges.get(`${to}->${from}`)).toBe(1);
    }

    // Euler characteristic for genus-3 surface (4 faces with 4 through-holes): V - E + F = 2 - 2g = -4
    expect(vertices.size - undirectedEdges.size + triangleCount).toBe(-4);

    // Every triangle has positive area and outward outer-strip normals
    const position = hollow.getAttribute("position");
    const normal = hollow.getAttribute("normal");
    const expectedHeight = edgeLength * Math.sqrt(2 / 3);
    const center = new THREE.Vector3(0, expectedHeight / 4, -edgeLength / (4 * Math.sqrt(3)));

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();

    for (let i = 0; i < position.count; i += 3) {
      a.fromBufferAttribute(position, i);
      b.fromBufferAttribute(position, i + 1);
      c.fromBufferAttribute(position, i + 2);
      const area = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
      expect(area).toBeGreaterThan(1e-5);

      if (i < 72) {
        // Outer strips face away from tetrahedron center
        n.fromBufferAttribute(normal, i);
        const centroid = a.clone().add(b).add(c).divideScalar(3);
        expect(n.dot(centroid.sub(center))).toBeGreaterThan(0);
      }
    }

    // Clean wireframe outline: 6 outer + 12 hole-rim + 12 inner-corner + 6 inner = 36 edges
    const edges = new THREE.EdgesGeometry(hollow, 24);
    expect(edges.getAttribute("position").count / 2).toBe(36);

    edges.dispose();
    solid.dispose();
    hollow.dispose();
  });

  it("rejects invalid edge lengths and strut width ratios", () => {
    expect(() => createTetrahedronGeometry(0)).toThrow();
    expect(() => createTetrahedronGeometry(-1)).toThrow();
    expect(() => createTetrahedronGeometry(1, { hollow: true, strutWidthRatio: 0 })).toThrow();
    expect(() => createTetrahedronGeometry(1, { hollow: true, strutWidthRatio: 0.25 })).toThrow();
  });
});
