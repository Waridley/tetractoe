import * as THREE from "three";

export const DEFAULT_HOLE_RADIUS_RATIO = 0.4;
export const DEFAULT_QUARTER_SEGMENTS = 4;
export const DEFAULT_EDGE_SEGMENTS = 4;
export const DEFAULT_RING_COUNT = 3;

export interface SphereGeometryOptions {
  hollow?: boolean;
  /**
   * Bore radius as a fraction of the sphere radius when `hollow` is true.
   * Must satisfy `0 < holeRadiusRatio < 1 / sqrt(3)` so the six circular
   * openings remain separate on the sphere.
   */
  holeRadiusRatio?: number;
  /** Angular segments per 45-degree quarter of each bore opening. */
  quarterSegments?: number;
  /** Segments along each outer edge of the hexagonal spherical patch. */
  edgeSegments?: number;
  /** Radial rings used to triangulate each outer spherical patch. */
  rings?: number;
}

interface Axes {
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
}

const OCTANTS: readonly Axes[] = [
  { a: new THREE.Vector3(1, 0, 0), b: new THREE.Vector3(0, 1, 0), c: new THREE.Vector3(0, 0, 1) },
  { a: new THREE.Vector3(1, 0, 0), b: new THREE.Vector3(0, 1, 0), c: new THREE.Vector3(0, 0, -1) },
  { a: new THREE.Vector3(1, 0, 0), b: new THREE.Vector3(0, -1, 0), c: new THREE.Vector3(0, 0, 1) },
  { a: new THREE.Vector3(1, 0, 0), b: new THREE.Vector3(0, -1, 0), c: new THREE.Vector3(0, 0, -1) },
  { a: new THREE.Vector3(-1, 0, 0), b: new THREE.Vector3(0, 1, 0), c: new THREE.Vector3(0, 0, 1) },
  { a: new THREE.Vector3(-1, 0, 0), b: new THREE.Vector3(0, 1, 0), c: new THREE.Vector3(0, 0, -1) },
  { a: new THREE.Vector3(-1, 0, 0), b: new THREE.Vector3(0, -1, 0), c: new THREE.Vector3(0, 0, 1) },
  { a: new THREE.Vector3(-1, 0, 0), b: new THREE.Vector3(0, -1, 0), c: new THREE.Vector3(0, 0, -1) },
];

function pushTriangle(
  positions: number[],
  normals: number[],
  p0: THREE.Vector3,
  n0: THREE.Vector3,
  p1: THREE.Vector3,
  n1: THREE.Vector3,
  p2: THREE.Vector3,
  n2: THREE.Vector3,
): void {
  const cross = new THREE.Vector3().subVectors(p1, p0).cross(new THREE.Vector3().subVectors(p2, p0));
  if (cross.dot(n0) < 0) {
    positions.push(p0.x, p0.y, p0.z, p2.x, p2.y, p2.z, p1.x, p1.y, p1.z);
    normals.push(n0.x, n0.y, n0.z, n2.x, n2.y, n2.z, n1.x, n1.y, n1.z);
    return;
  }
  positions.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
  normals.push(n0.x, n0.y, n0.z, n1.x, n1.y, n1.z, n2.x, n2.y, n2.z);
}

function pushQuad(
  positions: number[],
  normals: number[],
  p0: THREE.Vector3,
  n0: THREE.Vector3,
  p1: THREE.Vector3,
  n1: THREE.Vector3,
  p2: THREE.Vector3,
  n2: THREE.Vector3,
  p3: THREE.Vector3,
  n3: THREE.Vector3,
): void {
  pushTriangle(positions, normals, p0, n0, p1, n1, p2, n2);
  pushTriangle(positions, normals, p0, n0, p2, n2, p3, n3);
}

function edgeDirection(
  from: THREE.Vector3,
  to: THREE.Vector3,
  angle: number,
): THREE.Vector3 {
  return from.clone().multiplyScalar(Math.cos(angle)).addScaledVector(to, Math.sin(angle));
}

function capArcDirection(
  axis: THREE.Vector3,
  first: THREE.Vector3,
  second: THREE.Vector3,
  phi: number,
  cosAlpha: number,
  sinAlpha: number,
): THREE.Vector3 {
  return axis
    .clone()
    .multiplyScalar(cosAlpha)
    .addScaledVector(first.clone().multiplyScalar(Math.cos(phi)), sinAlpha)
    .addScaledVector(second.clone().multiplyScalar(Math.sin(phi)), sinAlpha);
}

function ringDirection(center: THREE.Vector3, boundary: THREE.Vector3, t: number): THREE.Vector3 {
  return center.clone().lerp(boundary, t).normalize();
}

function triangulatePatch(
  positions: number[],
  normals: number[],
  centerDirection: THREE.Vector3,
  boundaryDirections: THREE.Vector3[],
  radius: number,
  rings: number,
): void {
  const count = boundaryDirections.length;
  const ringDirections: THREE.Vector3[][] = [];

  for (let r = 1; r <= rings; r += 1) {
    const t = r / rings;
    ringDirections.push(
      boundaryDirections.map((direction) => ringDirection(centerDirection, direction, t)),
    );
  }

  const centerPoint = centerDirection.clone().multiplyScalar(radius);
  for (let k = 0; k < count; k += 1) {
    const next = (k + 1) % count;
    pushTriangle(
      positions,
      normals,
      centerPoint,
      centerDirection,
      ringDirections[0][k].clone().multiplyScalar(radius),
      ringDirections[0][k],
      ringDirections[0][next].clone().multiplyScalar(radius),
      ringDirections[0][next],
    );
  }

  for (let r = 0; r < rings - 1; r += 1) {
    for (let k = 0; k < count; k += 1) {
      const next = (k + 1) % count;
      const p0 = ringDirections[r][k].clone().multiplyScalar(radius);
      const p1 = ringDirections[r][next].clone().multiplyScalar(radius);
      const p2 = ringDirections[r + 1][next].clone().multiplyScalar(radius);
      const p3 = ringDirections[r + 1][k].clone().multiplyScalar(radius);
      pushQuad(
        positions,
        normals,
        p0,
        ringDirections[r][k],
        p1,
        ringDirections[r][next],
        p2,
        ringDirections[r + 1][next],
        p3,
        ringDirections[r + 1][k],
      );
    }
  }
}

function buildSolidSphere(radius: number, edgeSegments: number, rings: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];

  for (const { a, b, c } of OCTANTS) {
    const boundary: THREE.Vector3[] = [];

    for (let j = 0; j <= edgeSegments; j += 1) {
      boundary.push(edgeDirection(a, b, (j / edgeSegments) * (Math.PI / 2)));
    }
    for (let j = 1; j <= edgeSegments; j += 1) {
      boundary.push(edgeDirection(b, c, (j / edgeSegments) * (Math.PI / 2)));
    }
    for (let j = 1; j < edgeSegments; j += 1) {
      boundary.push(edgeDirection(c, a, (j / edgeSegments) * (Math.PI / 2)));
    }

    const center = a.clone().add(b).add(c).normalize();
    triangulatePatch(positions, normals, center, boundary, radius, rings);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.addGroup(0, positions.length / 3, 0);
  geometry.translate(0, radius, 0);
  return geometry;
}

function buildHollowSphere(
  size: number,
  holeRadiusRatio: number,
  quarterSegments: number,
  edgeSegments: number,
  rings: number,
): THREE.BufferGeometry {
  const cosAlpha = Math.sqrt(1 - holeRadiusRatio * holeRadiusRatio);
  const sinAlpha = holeRadiusRatio;
  const alpha = Math.acos(cosAlpha);
  const a = size / 2;
  const radius = a / cosAlpha;
  const boreRadius = radius * sinAlpha;
  const step = Math.PI / (4 * quarterSegments);

  const outerPositions: number[] = [];
  const outerNormals: number[] = [];
  const wallPositions: number[] = [];
  const wallNormals: number[] = [];

  for (const { a: ax, b: bx, c: cx } of OCTANTS) {
    const boundary: THREE.Vector3[] = [];

    for (let j = 0; j <= 2 * quarterSegments; j += 1) {
      boundary.push(capArcDirection(ax, bx, cx, j * step, cosAlpha, sinAlpha));
    }
    for (let j = 1; j <= edgeSegments; j += 1) {
      boundary.push(
        edgeDirection(ax, cx, alpha + (j / edgeSegments) * (Math.PI / 2 - 2 * alpha)),
      );
    }
    for (let j = 1; j <= 2 * quarterSegments; j += 1) {
      boundary.push(capArcDirection(cx, ax, bx, j * step, cosAlpha, sinAlpha));
    }
    for (let j = 1; j <= edgeSegments; j += 1) {
      boundary.push(
        edgeDirection(cx, bx, alpha + (j / edgeSegments) * (Math.PI / 2 - 2 * alpha)),
      );
    }
    for (let j = 1; j <= 2 * quarterSegments; j += 1) {
      boundary.push(capArcDirection(bx, cx, ax, j * step, cosAlpha, sinAlpha));
    }
    for (let j = 1; j < edgeSegments; j += 1) {
      boundary.push(
        edgeDirection(bx, ax, alpha + (j / edgeSegments) * (Math.PI / 2 - 2 * alpha)),
      );
    }

    const center = ax.clone().add(bx).add(cx).normalize();
    triangulatePatch(outerPositions, outerNormals, center, boundary, radius, rings);
  }

  const axes: Array<{
    axis: THREE.Vector3;
    first: THREE.Vector3;
    second: THREE.Vector3;
  }> = [
    { axis: new THREE.Vector3(1, 0, 0), first: new THREE.Vector3(0, 1, 0), second: new THREE.Vector3(0, 0, 1) },
    { axis: new THREE.Vector3(0, 1, 0), first: new THREE.Vector3(1, 0, 0), second: new THREE.Vector3(0, 0, 1) },
    { axis: new THREE.Vector3(0, 0, 1), first: new THREE.Vector3(1, 0, 0), second: new THREE.Vector3(0, 1, 0) },
  ];

  const sampleCount = 8 * quarterSegments;

  for (const { axis, first, second } of axes) {
    for (const sign of [1, -1]) {
      const innerPoints: THREE.Vector3[] = [];
      const outerPoints: THREE.Vector3[] = [];
      const normals: THREE.Vector3[] = [];

      for (let k = 0; k < sampleCount; k += 1) {
        const phi = k * step;
        const cos = Math.cos(phi);
        const sin = Math.sin(phi);
        const q = Math.max(Math.abs(cos), Math.abs(sin));

        innerPoints.push(
          axis
            .clone()
            .multiplyScalar(sign * boreRadius * q)
            .addScaledVector(first, boreRadius * cos)
            .addScaledVector(second, boreRadius * sin),
        );
        outerPoints.push(
          axis
            .clone()
            .multiplyScalar(sign * a)
            .addScaledVector(first, boreRadius * cos)
            .addScaledVector(second, boreRadius * sin),
        );
        normals.push(
          first.clone().multiplyScalar(-cos).addScaledVector(second, -sin),
        );
      }

      for (let k = 0; k < sampleCount; k += 1) {
        const next = (k + 1) % sampleCount;
        pushQuad(
          wallPositions,
          wallNormals,
          innerPoints[k],
          normals[k],
          innerPoints[next],
          normals[next],
          outerPoints[next],
          normals[next],
          outerPoints[k],
          normals[k],
        );
      }
    }
  }

  const outerVertexCount = outerPositions.length / 3;
  const wallVertexCount = wallPositions.length / 3;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute([...outerPositions, ...wallPositions], 3),
  );
  geometry.setAttribute(
    "normal",
    new THREE.Float32BufferAttribute([...outerNormals, ...wallNormals], 3),
  );
  geometry.addGroup(0, outerVertexCount, 0);
  geometry.addGroup(outerVertexCount, wallVertexCount, 1);
  geometry.translate(0, size / 2, 0);
  return geometry;
}

/**
 * Creates a sphere resting on `y = 0` with its bounding box centered in `x`
 * and `z`. When `hollow` is true, the sphere is bored by three mutually
 * perpendicular cylindrical passages through its center, leaving six circular
 * openings (material group 0 on the outer sphere, material group 1 on the bore
 * walls).
 */
export function createSphereGeometry(
  size: number,
  options: SphereGeometryOptions = {},
): THREE.BufferGeometry {
  if (!(size > 0)) {
    throw new Error("Sphere size must be positive");
  }

  const {
    hollow = false,
    holeRadiusRatio = DEFAULT_HOLE_RADIUS_RATIO,
    quarterSegments = DEFAULT_QUARTER_SEGMENTS,
    edgeSegments = DEFAULT_EDGE_SEGMENTS,
    rings = DEFAULT_RING_COUNT,
  } = options;

  if (!Number.isInteger(quarterSegments) || quarterSegments < 1) {
    throw new Error("quarterSegments must be an integer >= 1");
  }
  if (!Number.isInteger(edgeSegments) || edgeSegments < 1) {
    throw new Error("edgeSegments must be an integer >= 1");
  }
  if (!Number.isInteger(rings) || rings < 1) {
    throw new Error("rings must be an integer >= 1");
  }

  if (hollow) {
    if (!(holeRadiusRatio > 0 && holeRadiusRatio < 1 / Math.sqrt(3))) {
      throw new Error("holeRadiusRatio must be strictly between 0 and 1 / sqrt(3)");
    }
    return buildHollowSphere(size, holeRadiusRatio, quarterSegments, edgeSegments, rings);
  }

  return buildSolidSphere(size / 2, edgeSegments, rings);
}
