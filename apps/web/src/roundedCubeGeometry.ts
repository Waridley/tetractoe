import * as THREE from "three";

export const DEFAULT_SPHERE_RADIUS_RATIO = 1.24;
export const DEFAULT_HOLE_RADIUS_RATIO = 0.6;
export const DEFAULT_QUADRANT_SEGMENTS = 8;
export const DEFAULT_SHOULDER_RINGS = 4;

export interface RoundedCubeGeometryOptions {
  hollow?: boolean;
  /**
   * Sphere radius divided by the cube half-extent. Must lie strictly between
   * `1` and `Math.SQRT2` so the sphere rounds every edge and corner while
   * leaving six distinct circular flat faces.
   */
  sphereRadiusRatio?: number;
  /**
   * Radius of the circular through-holes as a fraction of each flat circular
   * face's radius. Must satisfy `0 < holeRadiusRatio < 1`.
   */
  holeRadiusRatio?: number;
  /** Angular segments per 90-degree quadrant of each circular face. */
  quadrantSegments?: number;
  /** Radial rings spanning each spherical shoulder from rim to sector seam. */
  shoulderRings?: number;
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

interface BoundarySample {
  a: number;
  b: number;
  cos: number;
  sin: number;
  maxTrig: number;
  phiMax: number;
}

function buildBoundarySamples(quadrantSegments: number): BoundarySample[] {
  const samples: BoundarySample[] = [];
  const push = (a: number, b: number) => {
    const rho = Math.hypot(a, b);
    const cos = a / rho;
    const sin = b / rho;
    samples.push({
      a,
      b,
      cos,
      sin,
      maxTrig: Math.max(Math.abs(cos), Math.abs(sin)),
      phiMax: Math.atan(rho),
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
 * Creates the exact intersection of a cube of side `size` and a concentric
 * sphere of radius `(size / 2) * sphereRadiusRatio`, resting flat on `y = 0`
 * (centered at `(0, size / 2, 0)`).
 *
 * All six cube faces are circular flat faces (material group 0) connected by a
 * smooth spherical surface rounding every edge and corner (material group 1).
 *
 * When `hollow` is true, bores three mutually perpendicular circular tunnels
 * through all six faces (material group 1), producing a watertight genus-5
 * surface whose circularity and hollowness are visible from every angle.
 */
export function createRoundedCubeGeometry(
  size: number,
  options: RoundedCubeGeometryOptions = {},
): THREE.BufferGeometry {
  if (!(size > 0)) {
    throw new Error("Rounded cube size must be positive");
  }

  const {
    hollow = false,
    sphereRadiusRatio = DEFAULT_SPHERE_RADIUS_RATIO,
    holeRadiusRatio = DEFAULT_HOLE_RADIUS_RATIO,
    quadrantSegments = DEFAULT_QUADRANT_SEGMENTS,
    shoulderRings = DEFAULT_SHOULDER_RINGS,
  } = options;

  if (!(sphereRadiusRatio > 1 && sphereRadiusRatio < Math.SQRT2)) {
    throw new Error("sphereRadiusRatio must be strictly between 1 and Math.SQRT2");
  }
  if (hollow && !(holeRadiusRatio > 0 && holeRadiusRatio < 1)) {
    throw new Error("holeRadiusRatio must be strictly between 0 and 1");
  }
  if (!Number.isInteger(quadrantSegments) || quadrantSegments < 2) {
    throw new Error("quadrantSegments must be an integer >= 2");
  }
  if (!Number.isInteger(shoulderRings) || shoulderRings < 1) {
    throw new Error("shoulderRings must be an integer >= 1");
  }

  const half = size / 2;
  const sphereRadius = half * sphereRadiusRatio;
  const faceRadius = Math.sqrt(sphereRadius * sphereRadius - half * half);
  const holeRadius = faceRadius * holeRadiusRatio;
  const phiRim = Math.acos(half / sphereRadius);

  const samples = buildBoundarySamples(quadrantSegments);
  const ringCount = samples.length;

  // Material group 0: 6 flat circular faces (disks or circular rings)
  const capPositions: number[] = [];
  const capNormals: number[] = [];
  // Material group 1: smooth spherical shoulders + hollow cylindrical tunnels
  const bodyPositions: number[] = [];
  const bodyNormals: number[] = [];

  for (const frame of FACE_FRAMES) {
    const faceNormal = frame.w;
    const faceCenter = combine(frame, 0, 0, half, half);

    const rimPoints = samples.map((sample) =>
      combine(frame, faceRadius * sample.cos, faceRadius * sample.sin, half, half),
    );

    if (!hollow) {
      for (let k = 0; k < ringCount; k += 1) {
        const next = (k + 1) % ringCount;
        pushTriangle(
          capPositions,
          capNormals,
          faceCenter,
          faceNormal,
          rimPoints[k],
          faceNormal,
          rimPoints[next],
          faceNormal,
        );
      }
    } else {
      const holePoints = samples.map((sample) =>
        combine(frame, holeRadius * sample.cos, holeRadius * sample.sin, half, half),
      );
      const tunnelBottomPoints = samples.map((sample) =>
        combine(
          frame,
          holeRadius * sample.cos,
          holeRadius * sample.sin,
          holeRadius * sample.maxTrig,
          half,
        ),
      );
      const tunnelNormals = samples.map((sample) =>
        combine(frame, -sample.cos, -sample.sin, 0, 0),
      );

      for (let k = 0; k < ringCount; k += 1) {
        const next = (k + 1) % ringCount;
        // Flat circular ring around the hole
        pushQuad(
          capPositions,
          capNormals,
          holePoints[k],
          faceNormal,
          rimPoints[k],
          faceNormal,
          rimPoints[next],
          faceNormal,
          holePoints[next],
          faceNormal,
        );
        // Cylindrical tunnel wall meeting the perpendicular tunnels
        pushQuad(
          bodyPositions,
          bodyNormals,
          holePoints[k],
          tunnelNormals[k],
          holePoints[next],
          tunnelNormals[next],
          tunnelBottomPoints[next],
          tunnelNormals[next],
          tunnelBottomPoints[k],
          tunnelNormals[k],
        );
      }
    }

    // Spherical shoulder grid from circular rim (ring 0) to sector seam (ring shoulderRings)
    const rings: Array<Array<{ p: THREE.Vector3; n: THREE.Vector3 }>> = [];
    for (let r = 0; r <= shoulderRings; r += 1) {
      const frac = r / shoulderRings;
      const ring: Array<{ p: THREE.Vector3; n: THREE.Vector3 }> = [];
      for (let k = 0; k < ringCount; k += 1) {
        const sample = samples[k];
        if (r === 0) {
          const p = rimPoints[k];
          const n = new THREE.Vector3(p.x, p.y - half, p.z).normalize();
          ring.push({ p, n });
        } else if (r === shoulderRings) {
          const invNorm = 1 / Math.hypot(sample.a, sample.b, 1);
          const n = combine(frame, sample.a * invNorm, sample.b * invNorm, invNorm, 0);
          const p = new THREE.Vector3(
            n.x * sphereRadius,
            n.y * sphereRadius + half,
            n.z * sphereRadius,
          );
          ring.push({ p, n });
        } else {
          const phi = phiRim + frac * (sample.phiMax - phiRim);
          const sinPhi = Math.sin(phi);
          const cosPhi = Math.cos(phi);
          const n = combine(frame, sinPhi * sample.cos, sinPhi * sample.sin, cosPhi, 0);
          const p = new THREE.Vector3(
            n.x * sphereRadius,
            n.y * sphereRadius + half,
            n.z * sphereRadius,
          );
          ring.push({ p, n });
        }
      }
      rings.push(ring);
    }

    for (let r = 0; r < shoulderRings; r += 1) {
      for (let k = 0; k < ringCount; k += 1) {
        const next = (k + 1) % ringCount;
        const a = rings[r][k];
        const b = rings[r + 1][k];
        const c = rings[r + 1][next];
        const d = rings[r][next];
        pushQuad(bodyPositions, bodyNormals, a.p, a.n, b.p, b.n, c.p, c.n, d.p, d.n);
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
