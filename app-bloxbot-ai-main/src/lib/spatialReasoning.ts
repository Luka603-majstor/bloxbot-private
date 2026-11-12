export type Vector3 = readonly [number, number, number];
export type Rotation3 = readonly [number, number, number];

export interface Bounds3 {
  min: Vector3;
  max: Vector3;
}

export interface Transform3 {
  position: Vector3;
  rotationDegrees: Rotation3;
  scale: Vector3;
}

export interface SpatialAlignment {
  transform: Transform3;
  correction: Vector3;
}

function cleanNumber(value: number): number {
  const nearestInteger = Math.round(value);
  return Math.abs(value - nearestInteger) < 1e-10 ? nearestInteger : value;
}

function assertFiniteVector(value: Vector3, name: string): void {
  if (value.length !== 3 || value.some((entry) => !Number.isFinite(entry))) {
    throw new TypeError(`${name} must contain three finite numbers.`);
  }
}

function rotatePoint(point: Vector3, rotationDegrees: Rotation3): Vector3 {
  const [rx, ry, rz] = rotationDegrees.map((value) => (value * Math.PI) / 180);
  const [x0, y0, z0] = point;
  const x1 = x0;
  const y1 = y0 * Math.cos(rx) - z0 * Math.sin(rx);
  const z1 = y0 * Math.sin(rx) + z0 * Math.cos(rx);
  const x2 = x1 * Math.cos(ry) + z1 * Math.sin(ry);
  const y2 = y1;
  const z2 = -x1 * Math.sin(ry) + z1 * Math.cos(ry);
  return [x2 * Math.cos(rz) - y2 * Math.sin(rz), x2 * Math.sin(rz) + y2 * Math.cos(rz), z2];
}

export function normalizeRotation(rotation: Rotation3): Rotation3 {
  assertFiniteVector(rotation, "rotation");
  const normalize = (value: number) => ((value % 360) + 360) % 360;
  return [normalize(rotation[0]), normalize(rotation[1]), normalize(rotation[2])];
}

export function boundsFromCenterSize(center: Vector3, size: Vector3): Bounds3 {
  assertFiniteVector(center, "center");
  assertFiniteVector(size, "size");
  if (size.some((value) => value < 0)) throw new RangeError("size values cannot be negative.");
  return {
    min: [center[0] - size[0] / 2, center[1] - size[1] / 2, center[2] - size[2] / 2],
    max: [center[0] + size[0] / 2, center[1] + size[1] / 2, center[2] + size[2] / 2],
  };
}

export function boundsSize(bounds: Bounds3): Vector3 {
  return [
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  ];
}

export function boundsCenter(bounds: Bounds3): Vector3 {
  return [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
}

export function transformBounds(bounds: Bounds3, transform: Transform3): Bounds3 {
  assertFiniteVector(transform.position, "position");
  assertFiniteVector(transform.rotationDegrees, "rotationDegrees");
  assertFiniteVector(transform.scale, "scale");
  if (transform.scale.some((value) => value <= 0)) {
    throw new RangeError("scale values must be greater than zero.");
  }

  const points: Vector3[] = [];
  for (const x of [bounds.min[0], bounds.max[0]]) {
    for (const y of [bounds.min[1], bounds.max[1]]) {
      for (const z of [bounds.min[2], bounds.max[2]]) {
        const scaled: Vector3 = [
          x * transform.scale[0],
          y * transform.scale[1],
          z * transform.scale[2],
        ];
        const rotated = rotatePoint(scaled, transform.rotationDegrees);
        points.push([
          rotated[0] + transform.position[0],
          rotated[1] + transform.position[1],
          rotated[2] + transform.position[2],
        ]);
      }
    }
  }

  return {
    min: [
      cleanNumber(Math.min(...points.map((point) => point[0]))),
      cleanNumber(Math.min(...points.map((point) => point[1]))),
      cleanNumber(Math.min(...points.map((point) => point[2]))),
    ],
    max: [
      cleanNumber(Math.max(...points.map((point) => point[0]))),
      cleanNumber(Math.max(...points.map((point) => point[1]))),
      cleanNumber(Math.max(...points.map((point) => point[2]))),
    ],
  };
}

export function alignBoundsToGround(
  localBounds: Bounds3,
  transform: Transform3,
  groundY = 0,
): SpatialAlignment {
  if (!Number.isFinite(groundY)) throw new TypeError("groundY must be finite.");
  const world = transformBounds(localBounds, transform);
  const correction: Vector3 = [0, groundY - world.min[1], 0];
  return {
    correction,
    transform: {
      ...transform,
      position: [
        transform.position[0],
        transform.position[1] + correction[1],
        transform.position[2],
      ],
    },
  };
}

export function alignBoundsToSurface(
  localBounds: Bounds3,
  transform: Transform3,
  axis: 0 | 1 | 2,
  surfaceCoordinate: number,
  side: "min" | "max" = "min",
): SpatialAlignment {
  if (!Number.isFinite(surfaceCoordinate)) {
    throw new TypeError("surfaceCoordinate must be finite.");
  }
  const world = transformBounds(localBounds, transform);
  const correctionAmount = surfaceCoordinate - world[side][axis];
  const correction: Vector3 = [
    axis === 0 ? correctionAmount : 0,
    axis === 1 ? correctionAmount : 0,
    axis === 2 ? correctionAmount : 0,
  ];
  return {
    correction,
    transform: {
      ...transform,
      position: [
        transform.position[0] + correction[0],
        transform.position[1] + correction[1],
        transform.position[2] + correction[2],
      ],
    },
  };
}

export function relativePosition(
  parentBounds: Bounds3,
  childSize: Vector3,
  anchor: Vector3,
  offset: Vector3 = [0, 0, 0],
): Vector3 {
  assertFiniteVector(anchor, "anchor");
  assertFiniteVector(offset, "offset");
  assertFiniteVector(childSize, "childSize");
  if (childSize.some((value) => value < 0)) throw new RangeError("childSize cannot be negative.");
  const positionOnAxis = (axis: 0 | 1 | 2) => {
    const parentSpan = parentBounds.max[axis] - parentBounds.min[axis];
    return (
      parentBounds.min[axis] +
      parentSpan * anchor[axis] -
      childSize[axis] * anchor[axis] +
      offset[axis]
    );
  };
  return [positionOnAxis(0), positionOnAxis(1), positionOnAxis(2)];
}

export function pivotOffset(bounds: Bounds3, pivot: Vector3): Vector3 {
  assertFiniteVector(pivot, "pivot");
  const offset = (axis: 0 | 1 | 2) =>
    bounds.min[axis] + (bounds.max[axis] - bounds.min[axis]) * pivot[axis];
  return [offset(0), offset(1), offset(2)];
}

export function collisionBounds(bounds: Bounds3, padding: number): Bounds3 {
  if (!Number.isFinite(padding)) throw new TypeError("padding must be finite.");
  const center = boundsCenter(bounds);
  const originalSize = boundsSize(bounds);
  const size: Vector3 = [
    Math.max(0, originalSize[0] + padding * 2),
    Math.max(0, originalSize[1] + padding * 2),
    Math.max(0, originalSize[2] + padding * 2),
  ];
  return boundsFromCenterSize(center, size);
}

export function boundsDistance(left: Bounds3, right: Bounds3): number {
  const gap = (axis: 0 | 1 | 2) =>
    Math.max(0, left.min[axis] - right.max[axis], right.min[axis] - left.max[axis]);
  return Math.hypot(gap(0), gap(1), gap(2));
}

export function boundsOverlap(left: Bounds3, right: Bounds3, tolerance = 0): boolean {
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new RangeError("tolerance must be a non-negative finite number.");
  }
  const overlaps = (axis: 0 | 1 | 2) =>
    left.min[axis] < right.max[axis] - tolerance && left.max[axis] > right.min[axis] + tolerance;
  return overlaps(0) && overlaps(1) && overlaps(2);
}

export function validateAttachment(
  parent: Bounds3,
  child: Bounds3,
  maximumDistance: number,
): { valid: boolean; distance: number } {
  if (!Number.isFinite(maximumDistance) || maximumDistance < 0) {
    throw new RangeError("maximumDistance must be non-negative and finite.");
  }
  const distance = boundsDistance(parent, child);
  return { valid: distance <= maximumDistance, distance };
}
