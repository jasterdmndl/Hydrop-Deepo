import type { ScrollStage } from '../config/station';

export interface FillState {
  progress: number;
  stage: ScrollStage;
  liters: number;
  /** Visual inner water height ratio in [0.06, 0.94] */
  fillRatio: number;
  /** 0 = sealed on neck, 1 = lifted off clear of opening */
  capLift: number;
  /** 0 = retracted above frame, 1 = positioned directly over jug opening */
  nozzleDrop: number;
  /** 0 = off, 1 = active pouring stream */
  streamOpacity: number;
  /** 0 = centered, 1 = glided right for final order card on wide screens */
  jugOffsetX: number;
  /** Camera orbit azimuth in radians */
  cameraAngle: number;
  /** Camera vertical offset */
  cameraY: number;
  /** Camera radial distance from jug center */
  cameraDistance: number;
}

export function clamp01(value: number): number {
  if (Number.isNaN(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

export function computeScrollProgress(
  scrollY: number,
  scrollHeight: number,
  innerHeight: number,
): number {
  const scrollable = scrollHeight - innerHeight;
  if (!Number.isFinite(scrollable) || scrollable <= 0) {
    return 0;
  }
  return clamp01(scrollY / scrollable);
}

function smoothRange(p: number, start: number, end: number): number {
  const t = clamp01((p - start) / (end - start));
  return t * t * (3 - 2 * t);
}

export function computeStage(progress: number): ScrollStage {
  const p = clamp01(progress);
  if (p < 0.22) {
    return 'uncap';
  }
  if (p < 0.70) {
    return 'pour';
  }
  if (p < 0.86) {
    return 'seal';
  }
  return 'system';
}

export function computeFillState(rawProgress: number): FillState {
  const p = clamp01(rawProgress);

  const capLift = smoothRange(p, 0.05, 0.20) * (1 - smoothRange(p, 0.72, 0.83));
  const nozzleDrop = smoothRange(p, 0.20, 0.28) * (1 - smoothRange(p, 0.67, 0.74));
  const streamOpacity = smoothRange(p, 0.27, 0.31) * (1 - smoothRange(p, 0.64, 0.68));
  const pourFraction = smoothRange(p, 0.28, 0.68);
  const jugOffsetX = smoothRange(p, 0.84, 0.96);

  const fillRatio = 0.06 + pourFraction * 0.88;
  const liters = Math.round(pourFraction * 25);

  return {
    progress: p,
    stage: computeStage(p),
    liters,
    fillRatio,
    capLift,
    nozzleDrop,
    streamOpacity,
    jugOffsetX,
    cameraAngle: 0.14 + Math.sin(p * Math.PI) * 0.42 - jugOffsetX * 0.12,
    cameraY: 0.36 + capLift * 0.22 - jugOffsetX * 0.16,
    cameraDistance: 5.15 + nozzleDrop * 0.55 + jugOffsetX * 0.15,
  };
}
