import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { GameState } from "@tetractoe/rules";
import { pieceAttribute, pieceDescription, squareName } from "@tetractoe/rules";
import { PieceAttributes } from "./PieceAttributes";
import { OrbitCameraController } from "../cameraController";
import { createSphereGeometry } from "../sphereGeometry";
import { createTetrahedronGeometry } from "../tetrahedronGeometry";
import type { Theme } from "../types";

interface Board3DProps {
  state: GameState;
  theme: Theme;
  onPlace: (index: number) => void;
  disabled: boolean;
  pendingPlacement: number | null;
  showLabels: boolean;
  highlightIndex?: number | null;
}

interface Palette {
  board: string;
  cell: string;
  cellEdge: string;
  base: string;
  lightPiece: string;
  lightBody: string;
  lightOutline: string;
  darkPiece: string;
  darkBody: string;
  darkOutline: string;
  accent: string;
}

interface CellRect {
  left: number;
  top: number;
  width: number;
  height: number;
  points: Array<{ x: number; y: number }>;
}

const PITCH = 1.15;
const CELL_SIZE = 0.96;
const BOARD_TOP = 0.11;
const HALF_CELL = CELL_SIZE / 2;

const FOCAL_PLANE_Y = BOARD_TOP + 0.28;
const BOARD_SIZE = PITCH * 4 + 0.34;
const BOARD_HALF = BOARD_SIZE / 2;

const DRAG_THRESHOLD = 4;
const DRAG_CLICK_SUPPRESS_MS = 350;
const POLAR_LIMIT_EPSILON = 1e-6;

const BASE_FOV = 35;
const BASE_MIN_RADIUS = 4.5;
const BASE_MAX_RADIUS = 20;
const DEFAULT_CAMERA_POSITION = { x: 0.3, y: 7.25, z: 6.75 };
const DEFAULT_RADIUS = Math.hypot(
  DEFAULT_CAMERA_POSITION.x,
  DEFAULT_CAMERA_POSITION.y - FOCAL_PLANE_Y,
  DEFAULT_CAMERA_POSITION.z,
);
const BASE_MAX_MAGNIFICATION = DEFAULT_RADIUS / BASE_MIN_RADIUS;
const BASE_MIN_MAGNIFICATION = DEFAULT_RADIUS / BASE_MAX_RADIUS;
// Must match --board-side-rem in styles.css.
const BOARD_SIDE_REM_FALLBACK = 21.5;

/**
 * Magnification expressed as a vertical field of view. Using the vertical FOV
 * keeps the board's apparent size stable when the frame is resized, while
 * leaving the camera far enough away to preserve the 3D perspective.
 */
function fovForMagnification(magnification: number): number {
  const halfBaseFov = THREE.MathUtils.degToRad(BASE_FOV / 2);
  return THREE.MathUtils.radToDeg(
    2 * Math.atan(Math.tan(halfBaseFov) / Math.max(magnification, 0.01)),
  );
}

/**
 * How much the board's intended CSS size exceeds its actual square frame. At
 * 100% scale with enough room this is 1; when the frame is too narrow for the
 * scaled board, the camera zooms in so the board looks the same size it would
 * as a scrolling top-down board.
 */
function boardZoomMagnification(stage: HTMLElement): number {
  const rootFontSize =
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const boardSideRem =
    Number.parseFloat(getComputedStyle(stage).getPropertyValue("--board-side-rem")) ||
    BOARD_SIDE_REM_FALLBACK;
  const intendedBoardSize = boardSideRem * rootFontSize;

  return Math.max(1, intendedBoardSize / Math.max(1, stage.clientWidth));
}

const PALETTES: Record<Theme, Palette> = {
  light: {
    board: "#cdd7e2",
    cell: "#e3e9ef",
    cellEdge: "#64748b",
    base: "#94a3b8",
    lightPiece: "#f4e8d5",
    lightBody: "#cbb08a",
    lightOutline: "#000000",
    darkPiece: "#1f2937",
    darkBody: "#111827",
    darkOutline: "#ffffff",
    accent: "#1d4ed8",
  },
  dark: {
    board: "#1e293b",
    cell: "#1e293b",
    cellEdge: "#94a3b8",
    base: "#334155",
    lightPiece: "#f8fafc",
    lightBody: "#cbd5e1",
    lightOutline: "#000000",
    darkPiece: "#0f172a",
    darkBody: "#020617",
    darkOutline: "#ffffff",
    accent: "#60a5fa",
  },
  sanctuary: {
    board: "#e2cfae",
    cell: "#6f7377",
    cellEdge: "#e2cfae",
    base: "#3a2418",
    lightPiece: "#f7ead5",
    lightBody: "#d6bd97",
    lightOutline: "#2b1a12",
    darkPiece: "#3a2418",
    darkBody: "#24140c",
    darkOutline: "#fbf5eb",
    accent: "#66c188",
  },
  "contrast-dark": {
    board: "#000000",
    cell: "#111111",
    cellEdge: "#ffffff",
    base: "#333333",
    lightPiece: "#ffffff",
    lightBody: "#d4d4d4",
    lightOutline: "#000000",
    darkPiece: "#000000",
    darkBody: "#333333",
    darkOutline: "#ffffff",
    accent: "#ffdd00",
  },
  "contrast-light": {
    board: "#ffffff",
    cell: "#f2f2f2",
    cellEdge: "#000000",
    base: "#b3b3b3",
    lightPiece: "#ffffff",
    lightBody: "#e0e0e0",
    lightOutline: "#000000",
    darkPiece: "#000000",
    darkBody: "#333333",
    darkOutline: "#ffffff",
    accent: "#0033cc",
  },
};

function buildPiece(piece: number, pending: boolean, palette: Palette): THREE.Group {
  const big = pieceAttribute(piece, "size");
  const triangle = pieceAttribute(piece, "shape");
  const hollow = !pieceAttribute(piece, "fill");
  const dark = pieceAttribute(piece, "color");

  const fill = dark ? palette.darkPiece : palette.lightPiece;
  const body = dark ? palette.darkBody : palette.lightBody;
  const outline = dark ? palette.darkOutline : palette.lightOutline;

  const capMaterial = new THREE.MeshStandardMaterial({
    color: fill,
    roughness: 0.44,
    metalness: 0.04,
    emissive: pending ? new THREE.Color(palette.accent) : new THREE.Color(0x000000),
    emissiveIntensity: pending ? 0.18 : 0,
  });
  const sideMaterial = new THREE.MeshStandardMaterial({
    color: body,
    roughness: 0.56,
    metalness: 0.03,
    emissive: pending ? new THREE.Color(palette.accent) : new THREE.Color(0x000000),
    emissiveIntensity: pending ? 0.12 : 0,
  });

  const pieceBaseY = 0.012;
  const group = new THREE.Group();

  if (triangle) {
    const edgeLength = big ? 0.76 : 0.43;
    const geometry = createTetrahedronGeometry(edgeLength, { hollow });
    const mesh = new THREE.Mesh(geometry, hollow ? [capMaterial, sideMaterial] : capMaterial);
    mesh.position.y = pieceBaseY;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry, 24),
      new THREE.LineBasicMaterial({ color: outline }),
    );
    edges.position.y = pieceBaseY;

    if (!hollow) {
      sideMaterial.dispose();
    }

    group.add(mesh);
    group.add(edges);
    return group;
  }

  const size = big ? 0.66 : 0.39;
  const geometry = createSphereGeometry(size, { hollow });
  const mesh = new THREE.Mesh(geometry, hollow ? [capMaterial, sideMaterial] : capMaterial);
  mesh.position.y = pieceBaseY;
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  if (!hollow) {
    sideMaterial.dispose();
  }

  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry, 40),
    new THREE.LineBasicMaterial({ color: outline }),
  );
  edges.position.y = pieceBaseY;

  group.add(mesh);
  group.add(edges);

  return group;
}

function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      if (Array.isArray(child.material)) {
        child.material.forEach((material) => material.dispose());
      } else {
        child.material.dispose();
      }
    } else if (child instanceof THREE.LineSegments) {
      child.geometry.dispose();
      child.material.dispose();
    }
  });
}

function createBoardGroup(palette: Palette): { group: THREE.Group; highlights: THREE.Mesh[] } {
  const group = new THREE.Group();
  const boardSize = BOARD_SIZE;
  const baseHeight = 0.32;

  const base = new THREE.Mesh(
    new THREE.BoxGeometry(boardSize, baseHeight, boardSize),
    new THREE.MeshStandardMaterial({ color: palette.base, roughness: 0.8, metalness: 0.02 }),
  );
  base.position.y = -baseHeight / 2 + 0.015;
  base.receiveShadow = true;
  group.add(base);

  const surface = new THREE.Mesh(
    new THREE.BoxGeometry(boardSize - 0.05, 0.08, boardSize - 0.05),
    new THREE.MeshStandardMaterial({ color: palette.board, roughness: 0.86, metalness: 0.01 }),
  );
  surface.position.y = 0.045;
  surface.receiveShadow = true;
  group.add(surface);

  const edgeMaterial = new THREE.LineBasicMaterial({ color: palette.cellEdge });
  const highlightMaterial = new THREE.MeshBasicMaterial({
    color: palette.accent,
    transparent: true,
    opacity: 0.26,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const highlights: THREE.Mesh[] = [];

  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      const x = (column - 1.5) * PITCH;
      const z = (row - 1.5) * PITCH;

      const cellGeometry = new THREE.BoxGeometry(CELL_SIZE, 0.07, CELL_SIZE);
      const cell = new THREE.Mesh(
        cellGeometry,
        new THREE.MeshStandardMaterial({ color: palette.cell, roughness: 0.9, metalness: 0 }),
      );
      cell.position.set(x, 0.085, z);
      cell.receiveShadow = true;
      group.add(cell);

      const cellEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(cellGeometry),
        edgeMaterial,
      );
      cellEdges.position.copy(cell.position);
      group.add(cellEdges);

      const highlight = new THREE.Mesh(
        new THREE.PlaneGeometry(CELL_SIZE * 1.03, CELL_SIZE * 1.03),
        highlightMaterial.clone(),
      );
      highlight.rotation.x = -Math.PI / 2;
      highlight.position.set(x, 0.13, z);
      highlight.visible = false;
      group.add(highlight);
      highlights.push(highlight);
    }
  }

  return { group, highlights };
}

function projectCellRect(
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
  index: number,
): CellRect {
  const row = Math.floor(index / 4);
  const column = index % 4;
  const x = (column - 1.5) * PITCH;
  const z = (row - 1.5) * PITCH;

  const corners = [
    new THREE.Vector3(x - HALF_CELL, BOARD_TOP, z - HALF_CELL),
    new THREE.Vector3(x + HALF_CELL, BOARD_TOP, z - HALF_CELL),
    new THREE.Vector3(x + HALF_CELL, BOARD_TOP, z + HALF_CELL),
    new THREE.Vector3(x - HALF_CELL, BOARD_TOP, z + HALF_CELL),
  ];

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const screenPoints: Array<{ x: number; y: number }> = [];

  for (const corner of corners) {
    const projected = corner.clone().project(camera);
    const screenX = ((projected.x + 1) / 2) * width;
    const screenY = ((1 - projected.y) / 2) * height;
    screenPoints.push({ x: screenX, y: screenY });
    minX = Math.min(minX, screenX);
    minY = Math.min(minY, screenY);
    maxX = Math.max(maxX, screenX);
    maxY = Math.max(maxY, screenY);
  }

  return {
    left: minX,
    top: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
    points: screenPoints.map((point) => ({
      x: point.x - minX,
      y: point.y - minY,
    })),
  };
}

export default function Board3D({
  state,
  theme,
  onPlace,
  disabled,
  pendingPlacement,
  showLabels,
  highlightIndex = null,
}: Board3DProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const boardElementRef = useRef<HTMLDivElement | null>(null);
  const resetButtonRef = useRef<HTMLButtonElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const boardRef = useRef<THREE.Group | null>(null);
  const highlightsRef = useRef<THREE.Mesh[]>([]);
  const hoveredRef = useRef<number | null>(null);
  const focusedRef = useRef<number | null>(null);
  const suppressClickUntilRef = useRef(0);
  const cameraResetRef = useRef<(() => void) | null>(null);
  const focusCellRef = useRef<((index: number) => void) | null>(null);

  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [rects, setRects] = useState<CellRect[]>([]);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [cameraMoved, setCameraMoved] = useState(false);

  useLayoutEffect(() => {
    if (!cameraMoved) {
      return;
    }
    const button = resetButtonRef.current;
    const board = boardElementRef.current;
    if (!button || !board) {
      return;
    }

    let frame: number | null = null;

    const positionButton = () => {
      frame = null;
      const boardRect = board.getBoundingClientRect();
      const wrap = board.closest<HTMLElement>(".board-wrap");
      const wrapRect = wrap?.getBoundingClientRect() ?? null;
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const left = Math.max(boardRect.left, wrapRect?.left ?? 0, 0);
      const top = Math.max(boardRect.top, wrapRect?.top ?? 0, 0);
      const right = Math.min(boardRect.right, wrapRect?.right ?? viewportWidth, viewportWidth);
      const bottom = Math.min(
        boardRect.bottom,
        wrapRect?.bottom ?? viewportHeight,
        viewportHeight,
      );
      const rootFontSize =
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const margin = rootFontSize * 0.5;
      const width = button.offsetWidth;
      const height = button.offsetHeight;

      if (right <= left || bottom <= top) {
        button.style.visibility = "hidden";
        return;
      }

      const maxLeft = Math.max(margin, viewportWidth - width - margin);
      const maxTop = Math.max(margin, viewportHeight - height - margin);
      const nextLeft = Math.min(Math.max(right - width - margin, margin), maxLeft);
      const nextTop = Math.min(Math.max(bottom - height - margin, margin), maxTop);

      button.style.visibility = "";
      button.style.left = `${nextLeft}px`;
      button.style.top = `${nextTop}px`;
    };

    const schedule = () => {
      if (frame === null) {
        frame = requestAnimationFrame(positionButton);
      }
    };

    positionButton();
    document.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);

    const observer = new ResizeObserver(schedule);
    observer.observe(board);
    const wrap = board.closest<HTMLElement>(".board-wrap");
    if (wrap) {
      observer.observe(wrap);
    }

    return () => {
      document.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [cameraMoved]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const stage: HTMLDivElement = host;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setRenderError("3D rendering is not available in this browser.");
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.setAttribute("aria-hidden", "true");
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.1, 100);
    camera.position.set(
      DEFAULT_CAMERA_POSITION.x,
      DEFAULT_CAMERA_POSITION.y,
      DEFAULT_CAMERA_POSITION.z,
    );

    const controller = new OrbitCameraController(camera, {
      targetHeight: FOCAL_PLANE_Y,
      bounds: {
        minX: -BOARD_HALF,
        maxX: BOARD_HALF,
        minZ: -BOARD_HALF,
        maxZ: BOARD_HALF,
      },
      minFov: fovForMagnification(BASE_MAX_MAGNIFICATION),
      maxFov: fovForMagnification(BASE_MIN_MAGNIFICATION),
    });

    scene.add(new THREE.HemisphereLight(0xffffff, 0x2b3442, 1.15));

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.1);
    keyLight.position.set(5.5, 9.5, 6);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -5;
    keyLight.shadow.camera.right = 5;
    keyLight.shadow.camera.top = 5;
    keyLight.shadow.camera.bottom = -5;
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 25;
    keyLight.shadow.bias = -0.0004;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xffffff, 0.55);
    fillLight.position.set(-6, 5, -5);
    scene.add(fillLight);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(16, 16),
      new THREE.ShadowMaterial({ opacity: 0.16 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.32;
    ground.receiveShadow = true;
    scene.add(ground);

    let rectsDirty = true;

    function updateRects() {
      const width = Math.max(1, stage.clientWidth);
      const height = Math.max(1, stage.clientHeight);
      camera.updateMatrixWorld();
      setRects(
        Array.from({ length: 16 }, (_, index) =>
          projectCellRect(camera, width, height, index),
        ),
      );
    }

    function focusCell(index: number) {
      if (index < 0 || index > 15) {
        return;
      }

      const row = Math.floor(index / 4);
      const column = index % 4;
      const x = (column - 1.5) * PITCH;
      const z = (row - 1.5) * PITCH;
      const width = Math.max(1, stage.clientWidth);
      const height = Math.max(1, stage.clientHeight);

      camera.updateMatrixWorld();
      const corners = [
        new THREE.Vector3(x - HALF_CELL, BOARD_TOP, z - HALF_CELL),
        new THREE.Vector3(x + HALF_CELL, BOARD_TOP, z - HALF_CELL),
        new THREE.Vector3(x + HALF_CELL, BOARD_TOP, z + HALF_CELL),
        new THREE.Vector3(x - HALF_CELL, BOARD_TOP, z + HALF_CELL),
      ];
      const fullyVisible = corners.every((corner) => {
        const projected = corner.clone().project(camera);
        const screenX = ((projected.x + 1) / 2) * width;
        const screenY = ((1 - projected.y) / 2) * height;
        return screenX >= 0 && screenX <= width && screenY >= 0 && screenY <= height;
      });

      if (fullyVisible) {
        return;
      }

      if (controller.focus(x, z)) {
        rectsDirty = true;
        setCameraMoved(!controller.isAtDefault());
      }
    }

    focusCellRef.current = focusCell;

    renderer.setAnimationLoop(() => {
      renderer.render(scene, camera);
      if (rectsDirty) {
        rectsDirty = false;
        updateRects();
        setCameraMoved(!controller.isAtDefault());
      }
    });

    function updateSize() {
      const width = Math.max(1, stage.clientWidth);
      const height = Math.max(1, stage.clientHeight);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;

      const magnification = boardZoomMagnification(stage);
      controller.updateFovRange(
        fovForMagnification(magnification * BASE_MAX_MAGNIFICATION),
        fovForMagnification(magnification * BASE_MIN_MAGNIFICATION),
        fovForMagnification(magnification),
      );

      updateRects();
    }

    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(host);
    updateSize();

    const boardElement = host.parentElement ?? host;
    const pointerPositions = new Map<number, { x: number; y: number }>();
    type PointerMode = "none" | "rotate" | "pan" | "touch";
    let pointerMode: PointerMode = "none";
    let activePointerId: number | null = null;
    let lastX = 0;
    let lastY = 0;
    let lastTouchMidX = 0;
    let lastTouchMidY = 0;
    let lastTouchDistance = 0;
    let dragged = false;
    let hadMultipleTouches = false;

    function recordDrag(deltaX: number, deltaY: number) {
      dragged = dragged || Math.hypot(deltaX, deltaY) > DRAG_THRESHOLD;
    }

    function handlePointerDown(event: PointerEvent) {
      if (event.pointerType === "mouse") {
        if (event.button === 0) {
          pointerMode = "rotate";
        } else if (event.button === 2) {
          pointerMode = "pan";
        } else {
          return;
        }

        activePointerId = event.pointerId;
        lastX = event.clientX;
        lastY = event.clientY;
        dragged = false;
        hadMultipleTouches = false;
        return;
      }

      pointerPositions.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });

      if (pointerPositions.size === 1) {
        pointerMode = "rotate";
        activePointerId = event.pointerId;
        lastX = event.clientX;
        lastY = event.clientY;
        dragged = false;
        hadMultipleTouches = false;
        return;
      }

      pointerMode = "touch";
      hadMultipleTouches = true;
      const points = Array.from(pointerPositions.values()).slice(0, 2);
      lastTouchMidX = (points[0].x + points[1].x) / 2;
      lastTouchMidY = (points[0].y + points[1].y) / 2;
      lastTouchDistance = Math.hypot(
        points[0].x - points[1].x,
        points[0].y - points[1].y,
      );
    }

    function handlePointerMove(event: PointerEvent) {
      if (event.pointerType === "mouse") {
        if (event.pointerId !== activePointerId) {
          return;
        }

        const deltaX = event.clientX - lastX;
        const deltaY = event.clientY - lastY;
        if (deltaX === 0 && deltaY === 0) {
          return;
        }

        lastX = event.clientX;
        lastY = event.clientY;
        recordDrag(deltaX, deltaY);

        const changed =
          pointerMode === "rotate"
            ? controller.rotate(deltaX, deltaY, stage.clientHeight)
            : pointerMode === "pan"
              ? controller.pan(deltaX, deltaY, stage.clientHeight)
              : false;

        if (changed) {
          rectsDirty = true;
        }
        return;
      }

      if (!pointerPositions.has(event.pointerId)) {
        return;
      }
      pointerPositions.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });

      if (pointerMode === "rotate" && event.pointerId === activePointerId) {
        const deltaX = event.clientX - lastX;
        const deltaY = event.clientY - lastY;
        if (deltaX === 0 && deltaY === 0) {
          return;
        }

        lastX = event.clientX;
        lastY = event.clientY;
        recordDrag(deltaX, deltaY);

        const polarBefore = controller.getPolarAngle();
        const atMinPolar =
          polarBefore <= controller.getMinPolarAngle() + POLAR_LIMIT_EPSILON;
        const atMaxPolar =
          polarBefore >= controller.getMaxPolarAngle() - POLAR_LIMIT_EPSILON;

        if (controller.rotate(deltaX, deltaY, stage.clientHeight)) {
          rectsDirty = true;
        }

        // Once the vertical rotation limit is reached, let the touch gesture
        // scroll the page instead of continuing to push against the limit.
        if ((atMinPolar && deltaY > 0) || (atMaxPolar && deltaY < 0)) {
          window.scrollBy(0, -deltaY);
        }
        return;
      }

      if (pointerMode !== "touch") {
        return;
      }

      const points = Array.from(pointerPositions.values()).slice(0, 2);
      if (points.length < 2) {
        return;
      }

      const midX = (points[0].x + points[1].x) / 2;
      const midY = (points[0].y + points[1].y) / 2;
      const distance = Math.hypot(
        points[0].x - points[1].x,
        points[0].y - points[1].y,
      );

      const deltaX = midX - lastTouchMidX;
      const deltaY = midY - lastTouchMidY;
      const distanceDelta = distance - lastTouchDistance;
      recordDrag(deltaX, deltaY);
      recordDrag(0, distanceDelta);

      if (controller.pan(deltaX, deltaY, stage.clientHeight)) {
        rectsDirty = true;
      }

      if (lastTouchDistance > 0 && distance > 0) {
        if (controller.zoom(lastTouchDistance / distance)) {
          rectsDirty = true;
        }
      }

      lastTouchMidX = midX;
      lastTouchMidY = midY;
      lastTouchDistance = distance;
    }

    function handlePointerEnd(event: PointerEvent) {
      const wasMultiTouch = hadMultipleTouches;

      if (event.pointerType === "mouse") {
        if (event.pointerId === activePointerId) {
          pointerMode = "none";
          activePointerId = null;
        }
      } else {
        pointerPositions.delete(event.pointerId);

        if (pointerPositions.size === 0) {
          pointerMode = "none";
          activePointerId = null;
        } else if (pointerPositions.size === 1) {
          const [pointerId, point] = Array.from(pointerPositions.entries())[0];
          pointerMode = "rotate";
          activePointerId = pointerId;
          lastX = point.x;
          lastY = point.y;
        } else {
          pointerMode = "touch";
          const points = Array.from(pointerPositions.values()).slice(0, 2);
          lastTouchMidX = (points[0].x + points[1].x) / 2;
          lastTouchMidY = (points[0].y + points[1].y) / 2;
          lastTouchDistance = Math.hypot(
            points[0].x - points[1].x,
            points[0].y - points[1].y,
          );
        }
      }

      if (dragged || wasMultiTouch) {
        suppressClickUntilRef.current = performance.now() + DRAG_CLICK_SUPPRESS_MS;
      }

      dragged = false;
      if (pointerPositions.size === 0) {
        hadMultipleTouches = false;
      }
    }

    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      const multiplier =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? stage.clientHeight
            : 1;
      const factor = Math.exp(event.deltaY * multiplier * 0.0015);

      if (controller.zoom(factor)) {
        rectsDirty = true;
      }
    }

    function handleContextMenu(event: MouseEvent) {
      event.preventDefault();
    }

    function resetPointers() {
      pointerPositions.clear();
      pointerMode = "none";
      activePointerId = null;
      dragged = false;
      hadMultipleTouches = false;
    }

    boardElement.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerEnd);
    window.addEventListener("pointercancel", handlePointerEnd);
    window.addEventListener("blur", resetPointers);
    boardElement.addEventListener("wheel", handleWheel, { passive: false });
    boardElement.addEventListener("contextmenu", handleContextMenu);

    rendererRef.current = renderer;
    sceneRef.current = scene;
    cameraRef.current = camera;
    cameraResetRef.current = () => {
      if (controller.reset()) {
        rectsDirty = true;
        setCameraMoved(false);
      }
    };

    return () => {
      resizeObserver.disconnect();
      boardElement.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
      window.removeEventListener("blur", resetPointers);
      boardElement.removeEventListener("wheel", handleWheel);
      boardElement.removeEventListener("contextmenu", handleContextMenu);
      renderer.setAnimationLoop(null);
      renderer.dispose();
      scene.traverse(disposeObject);
      if (renderer.domElement.parentElement === host) {
        host.removeChild(renderer.domElement);
      }
      rendererRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      cameraResetRef.current = null;
      focusCellRef.current = null;
    };
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) {
      return;
    }

    if (boardRef.current) {
      scene.remove(boardRef.current);
      disposeObject(boardRef.current);
    }

    const palette = PALETTES[theme];
    const { group, highlights } = createBoardGroup(palette);

    for (let index = 0; index < 16; index += 1) {
      const piece = state.board[index];
      if (piece !== null) {
        const pieceGroup = buildPiece(piece, false, palette);
        pieceGroup.position.set(
          (index % 4 - 1.5) * PITCH,
          BOARD_TOP,
          (Math.floor(index / 4) - 1.5) * PITCH,
        );
        group.add(pieceGroup);
      }
    }

    if (
      pendingPlacement !== null &&
      state.currentPiece !== null &&
      state.board[pendingPlacement] === null
    ) {
      const pending = buildPiece(state.currentPiece, true, palette);
      pending.position.set(
        (pendingPlacement % 4 - 1.5) * PITCH,
        BOARD_TOP,
        (Math.floor(pendingPlacement / 4) - 1.5) * PITCH,
      );
      group.add(pending);
    }

    scene.add(group);
    boardRef.current = group;
    highlightsRef.current = highlights;

    const active = new Set<number>();
    if (hoveredRef.current !== null) {
      active.add(hoveredRef.current);
    }
    if (focusedRef.current !== null) {
      active.add(focusedRef.current);
    }
    if (pendingPlacement !== null) {
      active.add(pendingPlacement);
    }
    highlights.forEach((highlight, index) => {
      highlight.visible = active.has(index);
    });

    if (rendererRef.current && cameraRef.current) {
      rendererRef.current.render(scene, cameraRef.current);
    }
  }, [theme, state.board, state.currentPiece, pendingPlacement]);

  useEffect(() => {
    const active = new Set<number>();
    if (hovered !== null) {
      active.add(hovered);
    }
    if (focused !== null) {
      active.add(focused);
    }
    if (pendingPlacement !== null) {
      active.add(pendingPlacement);
    }
    highlightsRef.current.forEach((highlight, index) => {
      highlight.visible = active.has(index);
    });
  }, [hovered, focused, pendingPlacement]);

  useEffect(() => {
    if (highlightIndex !== null) {
      focusCellRef.current?.(highlightIndex);
    }
  }, [highlightIndex]);

  if (renderError) {
    return (
      <div className="board board-3d" role="grid" aria-label="Game board, four rows by four columns">
        <p className="alert" role="alert">
          {renderError}
        </p>
      </div>
    );
  }

  return (
    <div ref={boardElementRef} className="board board-3d">
      <div ref={hostRef} className="board-3d-stage" />
      <p id="board-3d-camera-hint" className="sr-only">
        Drag with one finger or the left mouse button to rotate. Drag with two fingers or the
        right mouse button to pan. Pinch or scroll to zoom. On touch, continue dragging past
        the vertical rotation limits to scroll the page. A reset camera button appears whenever
        the view has been moved.
      </p>
      <div
        className="board-3d-overlay"
        role="grid"
        aria-label="Game board, four rows by four columns"
        aria-describedby="board-3d-camera-hint"
      >
        {[0, 1, 2, 3].map((row) => (
          <div role="row" key={row} className="board-3d-row">
            {[0, 1, 2, 3].map((column) => {
              const index = row * 4 + column;
              const piece = state.board[index];
              const displayedPiece =
                piece ?? (pendingPlacement === index ? state.currentPiece : null);
              const occupied = piece !== null;
              const canPlace = !occupied && state.currentPiece !== null && !disabled;
              const winning = state.winnerLine?.includes(index) ?? false;
              const label = `${squareName(index)}, ${
                displayedPiece !== null ? pieceDescription(displayedPiece) : "empty"
              }${winning ? ", winning line" : ""}`;
              const rect = rects[index];
              const clipPath = rect
                ? `polygon(${rect.points
                    .map((point) => `${point.x}px ${point.y}px`)
                    .join(", ")})`
                : undefined;

              return (
                <div
                  role="gridcell"
                  key={index}
                  className="board-3d-cell"
                  style={
                    rect
                      ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
                      : { display: "none" }
                  }
                >
                  <button
                    type="button"
                    className={`cell${pendingPlacement === index ? " pending" : ""}${
                      winning ? " winning" : ""
                    }${highlightIndex === index ? " tutorial-target" : ""}`}
                    style={clipPath ? { clipPath } : undefined}
                    aria-label={label}
                    aria-disabled={!canPlace}
                    data-index={index}
                    onClick={() => {
                      if (performance.now() < suppressClickUntilRef.current) {
                        return;
                      }
                      if (canPlace) {
                        onPlace(index);
                      }
                    }}
                    onMouseEnter={() => {
                      hoveredRef.current = index;
                      setHovered(index);
                    }}
                    onMouseLeave={() => {
                      hoveredRef.current = null;
                      setHovered(null);
                    }}
                    onFocus={() => {
                      focusedRef.current = index;
                      setFocused(index);
                    }}
                    onBlur={() => {
                      focusedRef.current = null;
                      setFocused(null);
                    }}
                    onKeyDown={(event) => {
                      const nextRow = Math.floor(index / 4);
                      const nextColumn = index % 4;
                      let targetRow = nextRow;
                      let targetColumn = nextColumn;

                      if (event.key === "ArrowLeft") {
                        targetColumn = Math.max(0, nextColumn - 1);
                      } else if (event.key === "ArrowRight") {
                        targetColumn = Math.min(3, nextColumn + 1);
                      } else if (event.key === "ArrowUp") {
                        targetRow = Math.max(0, nextRow - 1);
                      } else if (event.key === "ArrowDown") {
                        targetRow = Math.min(3, nextRow + 1);
                      } else {
                        return;
                      }

                      event.preventDefault();
                      const target = targetRow * 4 + targetColumn;
                      const targetButton = document.querySelector<HTMLButtonElement>(
                        `.board-3d button[data-index="${target}"]`,
                      );
                      targetButton?.focus();
                    }}
                  />
                  {showLabels && displayedPiece !== null && (
                    <span className="piece-labels" aria-hidden="true">
                      <PieceAttributes piece={displayedPiece} />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {cameraMoved && (
        <button
          ref={resetButtonRef}
          type="button"
          className="board-3d-camera-reset"
          aria-label="Reset camera view"
          title="Reset camera view"
          onClick={() => cameraResetRef.current?.()}
        >
          <svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true" focusable="false">
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              d="M2.21 12.34A9.8 9.8 0 1 0 5.19 4.95"
            />
            <path fill="currentColor" d="M3.75 6.8 4.29 2.28 8 5.18Z" />
            <g fill="currentColor">
              <circle cx="8.65" cy="9.35" r="1.9" />
              <circle cx="12.55" cy="9.35" r="1.9" />
              <rect x="6.8" y="11.1" width="7.6" height="5" rx="1.1" />
              <path d="M14.2 12.9 17.1 11.65a.45.45 0 0 1 .5.41v3.08a.45.45 0 0 1-.5.41L14.2 14.3Z" />
            </g>
          </svg>
        </button>
      )}
    </div>
  );
}
