import * as THREE from "three";

export const DEFAULT_OUTER_RADIUS_RATIO = 0.5;
export const DEFAULT_INNER_RADIUS_RATIO = 0.6;
export const DEFAULT_QUADRANT_SEGMENTS = 8;

export interface CylinderCrossGeometryOptions {
  hollow?: boolean;
  /**
   * Cylinder radius divided by half the total span (`size / 2`). Must satisfy
   * `0 < outerRadiusRatio < 1` so all six circular arms protrude past the
   * central crossing.
   */
  outerRadiusRatio?: number;
  /**
   * Inner bore radius as a fraction of the outer cylinder radius when `hollow`
   * is true. Must satisfy `0 < innerRadiusRatio < 1`.
   */
  innerRadiusRatio?: number;
  /** Angular segments per 90-degree quadrant of each cylinder. */
  quadrantSegments?: number;
}

interface FaceFrame {
  u: THREE.Vector3;
  v: THREE.Vector3;
  w: THREE.Vector3;
}

const FACE_FRAMES: readonly FaceFrame[] = [
  { u: new THREE.Vector3(0, 0, -1), v: new THREE.Vector3(0, 1, 0), w: new THREE.Vector3(1, 0, 0) },
  { u: new THREE.Vector3(0, 0, 1), v: new THREE.Vector3(0, 1, 0), w: new THREE.Vector3(-1, 0, 0) },
  { u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 0, -1), w: new THREE.Vector3(0, 1, 0) },
  { u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 0, 1), w: new THREE.Vector3(0, -1, 0) },
  { u: new THREE.Vector3(1, 0, 0), v: new THREE.Vector3(0, 1, 0), w: new THREE.Vector3(0, 0, 1) },
  { u: new THREE.Vector3(-1, 0, 0), v: new THREE.Vector3(0, 1, 0), w: new THREE.Vector3(0, 0, -1) },
];

interface AngleSample {
  cos: number;
  sin: number;
  maxTrig: number;
}

function buildAngleSamples(quadrantSegments: number): AngleSample[] {
  const samples: AngleSample[] = [];
  const push = (a: number, b: number) => {
    const rho = Math.hypot(a, b);
    const cos = a / rho;
    const sin = b / rho;
    samples.push({
      cos,
      sin,
      maxTrig: Math.max(Math.abs(cos), Math.abs(sin)),
    });
  };

  for (let j = 0; j < quadrantSegments; j += 1) {
    push(1, -1 + (2 * j) / quadrantSegments);
  }
  for (let j = 0; j < quadrantSegments; j += 1) {
    push(1 - (2 * j) / quadrantSegments, 1);
  }
  for (let j = 0; j < quadrantSegments; j += 1) {
    push(-1, 1 - (2 * j) / quadrantSegments);
  }
  for (let j = 0; j < quadrantSegments; j += 1) {
    push(-1 + (2 * j) / quadrantSegments, -1);
  }

  return samples;
}

function combine(
  frame: FaceFrame,
  uCoeff: number,
  vCoeff: number,
  wCoeff: number,
  yOffset: number,
): THREE.Vector3 {
  return new THREE.Vector3(
    frame.u.x * uCoeff + frame.v.x * vCoeff + frame.w.x * wCoeff,
    frame.u.y * uCoeff + frame.v.y * vCoeff + frame.w.y * wCoeff + yOffset,
    frame.u.z * uCoeff + frame.v.z * vCoeff + frame.w.z * wCoeff,
  );
}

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

/**
 * Creates the exact union of three mutually perpendicular cylinders of length
 * `size` centered at `(0, size / 2, 0)`, resting flat on `y = 0`.
 *
 * Viewed directly along any of the three axes, the silhouette is a `+` cross
 * with a circular end face at the center (material group 0) and smooth
 * cylindrical barrels meeting along exact elliptical saddle curves (material
 * group 1).
 *
 * When `hollow` is true, bores concentric cylindrical passages along all three
 * axes (6-way pipe cross), forming a watertight genus-5 surface whose circular
 * ends and hollow interior are visible from every angle.
 */
export function createCylinderCrossGeometry(
  size: number,
  options: CylinderCrossGeometryOptions = {},
): THREE.BufferGeometry {
  if (!(size > 0)) {
    throw new Error("Cylinder cross size must be positive");
  }

  const {
    hollow = false,
    outerRadiusRatio = DEFAULT_OUTER_RADIUS_RATIO,
    innerRadiusRatio = DEFAULT_INNER_RADIUS_RATIO,
    quadrantSegments = DEFAULT_QUADRANT_SEGMENTS,
  } = options;

  if (!(outerRadiusRatio > 0 && outerRadiusRatio < 1)) {
    throw new Error("outerRadiusRatio must be strictly between 0 and 1");
  }
  if (hollow && !(innerRadiusRatio > 0 && innerRadiusRatio < 1)) {
    throw new Error("innerRadiusRatio must be strictly between 0 and 1");
  }
  if (!Number.isInteger(quadrantSegments) || quadrantSegments < 2) {
    throw new Error("quadrantSegments must be an integer >= 2");
  }

  const half = size / 2;
  const outerRadius = half * outerRadiusRatio;
  const innerRadius = outerRadius * innerRadiusRatio;

  const samples = buildAngleSamples(quadrantSegments);
  const ringCount = samples.length;

  // Material group 0: 6 flat circular end faces (disks or circular rings)
  const capPositions: number[] = [];
  const capNormals: number[] = [];
  // Material group 1: outer cylinder barrels + inner hollow bores
  const bodyPositions: number[] = [];
  const bodyNormals: number[] = [];

  for (const frame of FACE_FRAMES) {
    const faceNormal = frame.w;
    const faceCenter = combine(frame, 0, 0, half, half);

    const outerRim = samples.map((sample) =>
      combine(frame, outerRadius * sample.cos, outerRadius * sample.sin, half, half),
    );
    const outerSeam = samples.map((sample) =>
      combine(
        frame,
        outerRadius * sample.cos,
        outerRadius * sample.sin,
        outerRadius * sample.maxTrig,
        half,
      ),
    );
    const outerNormals = samples.map((sample) =>
      combine(frame, sample.cos, sample.sin, 0, 0),
    );

    // Outer cylinder wall from end cap down to intersection seam with perpendicular cylinders
    for (let k = 0; k < ringCount; k += 1) {
      const next = (k + 1) % ringCount;
      pushQuad(
        bodyPositions,
        bodyNormals,
        outerRim[k],
        outerNormals[k],
        outerSeam[k],
        outerNormals[k],
        outerSeam[next],
        outerNormals[next],
        outerRim[next],
        outerNormals[next],
      );
    }

    if (!hollow) {
      for (let k = 0; k < ringCount; k += 1) {
        const next = (k + 1) % ringCount;
        pushTriangle(
          capPositions,
          capNormals,
          faceCenter,
          faceNormal,
          outerRim[k],
          faceNormal,
          outerRim[next],
          faceNormal,
        );
      }
    } else {
      const innerRim = samples.map((sample) =>
        combine(frame, innerRadius * sample.cos, innerRadius * sample.sin, half, half),
      );
      const innerSeam = samples.map((sample) =>
        combine(
          frame,
          innerRadius * sample.cos,
          innerRadius * sample.sin,
          innerRadius * sample.maxTrig,
          half,
        ),
      );
      const innerNormals = samples.map((sample) =>
        combine(frame, -sample.cos, -sample.sin, 0, 0),
      );

      for (let k = 0; k < ringCount; k += 1) {
        const next = (k + 1) % ringCount;
        // Flat circular ring end face
        pushQuad(
          capPositions,
          capNormals,
          innerRim[k],
          faceNormal,
          outerRim[k],
          faceNormal,
          outerRim[next],
          faceNormal,
          innerRim[next],
          faceNormal,
        );
        // Inner hollow bore wall
        pushQuad(
          bodyPositions,
          bodyNormals,
          innerRim[k],
          innerNormals[k],
          innerRim[next],
          innerNormals[next],
          innerSeam[next],
          innerNormals[next],
          innerSeam[k],
          innerNormals[k],
        );
      }
    }
  }

  const capVertexCount = capPositions.length / 3;
  const bodyVertexCount = bodyPositions.length / 3;

  const positions = [...capPositions, ...bodyPositions];
  const normals = [...capNormals, ...bodyNormals];

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.addGroup(0, capVertexCount, 0);
  geometry.addGroup(capVertexCount, bodyVertexCount, 1);
  return geometry;
}
