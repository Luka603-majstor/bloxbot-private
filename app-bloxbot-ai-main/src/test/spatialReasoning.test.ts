import { describe, expect, it } from "vitest";

import {
  alignBoundsToGround,
  alignBoundsToSurface,
  boundsDistance,
  boundsFromCenterSize,
  boundsOverlap,
  boundsSize,
  collisionBounds,
  normalizeRotation,
  pivotOffset,
  relativePosition,
  transformBounds,
  validateAttachment,
  type Transform3,
} from "../lib/spatialReasoning";

describe("3D spatial reasoning", () => {
  it("transforms bounding boxes using scale, rotation, and translation", () => {
    const local = boundsFromCenterSize([0, 0, 0], [2, 4, 6]);
    const transform: Transform3 = {
      position: [10, 2, -3],
      rotationDegrees: [0, 90, 0],
      scale: [1, 1, 1],
    };
    const world = transformBounds(local, transform);
    expect(boundsSize(world)).toEqual([6, 4, 2]);
    expect(world.min).toEqual([7, 0, -4]);
    expect(world.max).toEqual([13, 4, -2]);
  });

  it("aligns a rotated component to ground or a specified surface", () => {
    const local = boundsFromCenterSize([0, 0, 0], [2, 4, 2]);
    const transform: Transform3 = {
      position: [0, 1, 0],
      rotationDegrees: [0, 0, 0],
      scale: [1, 1, 1],
    };
    expect(alignBoundsToGround(local, transform).transform.position).toEqual([0, 2, 0]);
    expect(alignBoundsToSurface(local, transform, 2, 8, "max").transform.position).toEqual([
      0, 1, 7,
    ]);
  });

  it("calculates pivots, relative attachment positions, and collision bounds", () => {
    const parent = boundsFromCenterSize([0, 5, 0], [10, 10, 8]);
    expect(pivotOffset(parent, [0.5, 0, 0.5])).toEqual([0, 0, 0]);
    expect(relativePosition(parent, [2, 2, 2], [0.5, 0.5, 0.5])).toEqual([-1, 4, -1]);
    expect(boundsSize(collisionBounds(parent, 1))).toEqual([12, 12, 10]);
  });

  it("detects overlap and separation from measured bounds", () => {
    const first = boundsFromCenterSize([0, 0, 0], [2, 2, 2]);
    const touching = boundsFromCenterSize([2, 0, 0], [2, 2, 2]);
    const separate = boundsFromCenterSize([5, 0, 0], [2, 2, 2]);
    expect(boundsOverlap(first, touching)).toBe(false);
    expect(boundsOverlap(first, boundsFromCenterSize([1, 0, 0], [2, 2, 2]))).toBe(true);
    expect(boundsDistance(first, separate)).toBe(3);
    expect(validateAttachment(first, touching, 0)).toEqual({ valid: true, distance: 0 });
    expect(normalizeRotation([-90, 720, 361])).toEqual([270, 0, 1]);
  });
});
