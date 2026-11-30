import * as THREE from "three";

const SQRT3 = Math.sqrt(3);
const SQRT_2_OVER_3 = Math.sqrt(2 / 3);
const MAX_STRUT_WIDTH_RATIO = SQRT3 / 8;

export const DEFAULT_STRUT_WIDTH_RATIO = 0.11;

export interface TetrahedronGeometryOptions {
  hollow?: boolean;
  /**
   * Face-plane width of each wireframe strut as a fraction of the tetrahedron
   * edge length. Must satisfy `0 < strutWidthRatio < Math.sqrt(3) / 8`.
   */
  strutWidthRatio?: number;
}

const TETRAHEDRON_FACES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 2, 1], // base (normal -y)
  [1, 2, 3], // back (normal +y, -z)
  [0, 1, 3], // front-right (normal +x, +y, +z)
  [2, 0, 3], // front-left (normal -x, +y, +z)
];

function pushTriangle(
  positions: number[],
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
): void {
  positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
}

function pushQuad(
  positions: number[],
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  d: THREE.Vector3,
): void {
  pushTriangle(positions, a, b, c);
  pushTriangle(positions, a, c, d);
}

/**
 * Creates a regular tetrahedron resting flat on `y = 0`, bounding-box centered
 * in `x` and `z`, with its front ridge facing `+z` so two distinct shaded faces
 * are always visible from the default 3D camera angle.
 *
 * When `hollow` is true, builds a watertight "solidified wireframe" (matching
 * Blender's Wireframe modifier with even thickness): each of the 6 edges has a
 * symmetric rhombus cross-section with outer face strips (material group 0) and
 * inner bevel walls (material group 1) framing a triangular cutout in all 4 faces.
 */
export function createTetrahedronGeometry(
  edgeLength: number,
  options: TetrahedronGeometryOptions = {},
): THREE.BufferGeometry {
  if (!(edgeLength > 0)) {
    throw new Error("Tetrahedron edgeLength must be positive");
  }

  const { hollow = false, strutWidthRatio = DEFAULT_STRUT_WIDTH_RATIO } = options;

  const baseCircumradius = edgeLength / SQRT3;
  const height = edgeLength * SQRT_2_OVER_3;
  const zOffset = -baseCircumradius / 4;

  const outer: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3] = [
    new THREE.Vector3(0, 0, baseCircumradius + zOffset),
    new THREE.Vector3(edgeLength / 2, 0, -baseCircumradius / 2 + zOffset),
    new THREE.Vector3(-edgeLength / 2, 0, -baseCircumradius / 2 + zOffset),
    new THREE.Vector3(0, height, zOffset),
  ];

  const positions: number[] = [];
  const geometry = new THREE.BufferGeometry();

  if (!hollow) {
    for (const [ia, ib, ic] of TETRAHEDRON_FACES) {
      pushTriangle(positions, outer[ia], outer[ib], outer[ic]);
    }
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.addGroup(0, positions.length / 3, 0);
    geometry.computeVertexNormals();
    return geometry;
  }

  if (!(strutWidthRatio > 0 && strutWidthRatio < MAX_STRUT_WIDTH_RATIO)) {
    throw new Error(
      `strutWidthRatio must be between 0 and ${MAX_STRUT_WIDTH_RATIO.toFixed(4)}`,
    );
  }

  const center = new THREE.Vector3(0, height / 4, zOffset);
  const holeScale = 1 - (6 * strutWidthRatio) / SQRT3;
  const innerScale = 1 - (8 * strutWidthRatio) / SQRT3;

  const inner = outer.map((vertex) => center.clone().lerp(vertex, innerScale));

  const outerPositions: number[] = [];
  const innerPositions: number[] = [];

  for (const face of TETRAHEDRON_FACES) {
    const faceVertices = face.map((index) => outer[index]);
    const faceCenter = new THREE.Vector3()
      .add(faceVertices[0])
      .add(faceVertices[1])
      .add(faceVertices[2])
      .divideScalar(3);

    const holeVertices = faceVertices.map((vertex) =>
      faceCenter.clone().lerp(vertex, holeScale),
    );
    const innerVertices = face.map((index) => inner[index]);

    for (let edge = 0; edge < 3; edge += 1) {
      const next = (edge + 1) % 3;
      pushQuad(
        outerPositions,
        faceVertices[edge],
        faceVertices[next],
        holeVertices[next],
        holeVertices[edge],
      );
      pushQuad(
        innerPositions,
        holeVertices[edge],
        holeVertices[next],
        innerVertices[next],
        innerVertices[edge],
      );
    }
  }

  const outerVertexCount = outerPositions.length / 3;
  const innerVertexCount = innerPositions.length / 3;

  positions.push(...outerPositions, ...innerPositions);
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.addGroup(0, outerVertexCount, 0);
  geometry.addGroup(outerVertexCount, innerVertexCount, 1);
  geometry.computeVertexNormals();
  return geometry;
}
