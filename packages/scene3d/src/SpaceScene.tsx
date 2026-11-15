"use client";
/**
 * Earth, Moon, Sun, lunar orbit, translucent arrival Moon, trajectory and rocket.
 * Space scene: 1 unit = 1000 km, Y up (from ECI_J2000 via eciToScene).
 * Everything arrives as props in contract types; this package never fetches anything.
 *
 * PLACEHOLDER: Planetary surface maps (Moon regolith & Earth continents/clouds) are
 * procedurally generated CanvasTextures until W2/W4 real imagery is integrated.
 */
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Html, Line, OrbitControls } from "@react-three/drei";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import * as THREE from "three";
import {
  riskScaleRgba,
  EARTH_RADIUS_KM,
  MOON_RADIUS_KM,
  SPACE_SCENE_KM_PER_UNIT,
  bodiesTrack,
  earthSiteEciKm,
  eciToScene,
  gmstRad,
  latLonToMoonFixed,
  moonAtUtcMs,
  type BodiesResponse,
  type BodiesTrack,
  type LatLon,
  type MoonState,
  type Site,
  type TrajectoryResponse,
  type Vec3,
} from "@lunar/contracts";
import { EARTH_SHADOW_RADIUS_KM, SUN_RADIUS_KM, computeSystemState, frameQuats } from "./moon-centric/model";
import {
  atmosphereFragment,
  earthFragment,
  earthVertex,
  moonFragment,
  moonVertex,
} from "./moon-centric/shaders";
import { moonTextureUrls } from "./moon-centric/system";
import { createSunSprite, SUN_CORE_FRACTION } from "./sunAppearance";
import { GalaxySkybox } from "./GalaxySkybox";

export type SpaceCameraFocus = "earth" | "moon" | "arrival";
export type SpaceLayerOverlay = "none" | "risk" | "illumination" | "earth_visibility" | "slope" | "elevation";

export interface SpaceSceneProps {
  /** One sample = one instant. The scene shows `bodies.samples[timeIndex]`. */
  bodies: BodiesResponse | null;
  /** Dense /bodies samples (e.g. hourly) spanning the trajectory, from the API. The Moon's position
   * and orientation at any instant are interpolated from these (or from `bodies` if absent). */
  moonTrack?: BodiesResponse | null;
  timeIndex?: number;
  /** Instantaneous ISO UTC time string to smoothly drive celestial bodies and Earth rotation. */
  currentTimeUtc?: string;
  /**
   * Centre of the time span the blue orbit ring covers when no trajectory is shown (e.g. the middle
   * of the mission window). Kept fixed while the view time moves, so the ring is not rebuilt.
   */
  orbitCenterUtc?: string;
  /** DE440 samples over the month the orbit ring covers (merged with the other samples for moonAt). */
  orbitTrack?: BodiesResponse | null;
  trajectory?: TrajectoryResponse | null;
  /** 0..1 along the trajectory, driven by the app's timeline. */
  trajectoryProgress?: number;
  sites?: Site[];
  selectedSiteId?: string | null;
  onSelectSite?: (id: string) => void;
  /** The selected point (a catalog site or free coordinates); marked on the Moon. */
  selectedPoint?: LatLon | null;
  /** Click anywhere on the Moon: the clicked selenographic point. */
  onSelectPoint?: (p: LatLon) => void;
  /** Double-click on the Moon: stand on that point. */
  onStandOnPoint?: (p: LatLon) => void;
  /** Sites being compared: a coloured ring on the Moon in each one's dock colour. */
  compareMarkers?: readonly { latDeg: number; lonDeg: number; color: string }[];
  /** Best-site highlights of the active layer, drawn as small green dots on the surface. */
  highlightMarkers?: readonly LatLon[];
  /** "moon" for real Moon view, "earth" for transfer orbit view, "arrival" for translucent landing view. */
  focus?: SpaceCameraFocus;
  /** Fixed Earth launch pad coordinates (defaults to Kennedy Space Center LC-39A). */
  launchSite?: LatLon;
  /** Highlights active thrust plume & flight state when true. */
  isLaunching?: boolean;
  /** Optional planetary heatmap overlay projected onto the 3D Moon sphere. */
  activeLayer?: SpaceLayerOverlay;
  /** Whole-Moon equirectangular map image (e.g. from the live /mission/map). Replaces `activeLayer` when set. */
  layerImageUrl?: string | null;
  /** Points ringed on top of `layerImageUrl` (e.g. the API's top passing cells). */
  layerHighlights?: readonly LatLon[];
  /** Show selenographic lat/lon grid + prime meridian in Moon shader. */
  showGrid?: boolean;
  /** Current sub-solar selenographic coordinates (used for time-accurate illumination overlay). */
  subSolar?: LatLon | null;
  /** Current sub-Earth selenographic coordinates (used for optical-libration visibility overlay). */
  subEarth?: LatLon | null;
}

const k = 1 / SPACE_SCENE_KM_PER_UNIT;
const MOON_R = MOON_RADIUS_KM * k;
const EARTH_R = EARTH_RADIUS_KM * k;
const DEFAULT_LAUNCH_SITE: LatLon = { latDeg: 28.573, lonDeg: -80.649 };

/** Convert MOON_ME -> J2000 quaternion [x, y, z, w] into scene space (Y up). */
function moonQuatToScene(q: readonly [number, number, number, number]): THREE.Quaternion {
  // eciToScene maps (x, y, z) -> (x, z, -y), so the rotation axis transforms identically.
  return new THREE.Quaternion(q[0], q[2], -q[1], q[3]).normalize();
}

/** Pure client-side analytical ephemeris for instant, continuous scrubbing without API delays. */
function analyticMoonStateAt(utcMs: number): MoonState & { sunPosKm: Vec3 } {
  const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
  const tDays = (utcMs - J2000_MS) / 86_400_000;
  const state = computeSystemState(tDays);
  const eps = 23.4392911 * (Math.PI / 180);
  const cosEps = Math.cos(eps);
  const sinEps = Math.sin(eps);

  const mEcl = state.moonGeoKm;
  const moonPosKm: Vec3 = [
    mEcl[0],
    mEcl[1] * cosEps - mEcl[2] * sinEps,
    mEcl[1] * sinEps + mEcl[2] * cosEps,
  ];

  const sEcl = state.sunGeoKm;
  const sunPosKm: Vec3 = [
    sEcl[0],
    sEcl[1] * cosEps - sEcl[2] * sinEps,
    sEcl[1] * sinEps + sEcl[2] * cosEps,
  ];

  const dtDays = 10 / 86400;
  const stateNext = computeSystemState(tDays + dtDays);
  const mNextEcl = stateNext.moonGeoKm;
  const mNextEci: Vec3 = [
    mNextEcl[0],
    mNextEcl[1] * cosEps - mNextEcl[2] * sinEps,
    mNextEcl[1] * sinEps + mNextEcl[2] * cosEps,
  ];
  const moonVelKmS: Vec3 = [
    (mNextEci[0] - moonPosKm[0]) / 10,
    (mNextEci[1] - moonPosKm[1]) / 10,
    (mNextEci[2] - moonPosKm[2]) / 10,
  ];

  const qScene = frameQuats(state, "inertial").moon;
  const moonQuat: [number, number, number, number] = [qScene[0], -qScene[2], qScene[1], qScene[3]];

  return { moonPosKm, moonVelKmS, moonQuat, sunPosKm };
}

interface TrajectoryCurveData {
  points: THREE.Vector3[];
  speedsKmS: number[];
  timesS: number[];
}

function interpScalarSeries(values: number[], idxFloat: number): number {
  if (values.length === 0) return 0;
  const clamped = THREE.MathUtils.clamp(idxFloat, 0, values.length - 1);
  const i0 = Math.floor(clamped);
  const i1 = Math.min(values.length - 1, i0 + 1);
  return THREE.MathUtils.lerp(values[i0], values[i1], clamped - i0);
}

/** Resample one polyline leg and its speed/time arrays cleanly along a centripetal spline. */
function sampleLegWithTelemetry(
  pts: THREE.Vector3[],
  speeds: number[],
  times: number[],
  count: number,
): TrajectoryCurveData {
  if (pts.length === 0) return { points: [], speedsKmS: [], timesS: [] };
  if (pts.length === 1 || count <= 1) {
    return {
      points: [pts[0].clone()],
      speedsKmS: [speeds[0] ?? 0],
      timesS: [times[0] ?? 0],
    };
  }
  const curve = new THREE.CatmullRomCurve3(pts, false, "centripetal");
  const outPts: THREE.Vector3[] = [];
  const outSpeeds: number[] = [];
  const outTimes: number[] = [];
  const maxSrcIdx = pts.length - 1;
  for (let i = 0; i < count; i++) {
    const u = i / (count - 1);
    outPts.push(curve.getPoint(u));
    outSpeeds.push(interpScalarSeries(speeds, u * maxSrcIdx));
    outTimes.push(interpScalarSeries(times, u * maxSrcIdx));
  }
  return { points: outPts, speedsKmS: outSpeeds, timesS: outTimes };
}

/**
 * Continuous orbital progress mapping for the Moon during flight:
 * 0.00 -> 0.72 (Earth departure -> LOI): Moon sweeps 0% -> 96% of its transit arc.
 * 0.72 -> 1.00 (Lunar Capture + Powered Descent): Moon continues smoothly from 96% -> 100%
 * while staying nearly stationary relative to the camera's local lunar frame.
 */
function computeMoonMoveAlpha(progress: number): number {
  const u = THREE.MathUtils.clamp(progress, 0, 1);
  if (u <= 0.72) {
    return 0.96 * (u / 0.72);
  }
  return 0.96 + 0.04 * ((u - 0.72) / 0.28);
}

/**
 * Build ordered 3D vertices + speed/time samples for the mission legs:
 * 0..36 (0%..10%): Earth Ascent + Single Clean Parking Orbit Pass
 * 36..259 (10%..72%): Cislunar 3-body transfer -> LOI (converging on M(computeMoonMoveAlpha(0.72)))
 * 259..309 (72%..86%): Lunar Capture Orbit tracking M(0.72 -> 0.86)
 * 309..359 (86%..100%): Guided Powered Descent tracking M(0.86 -> 1.00) onto exact landing site
 */
function buildTrajectoryCurveData(
  trajectory: TrajectoryResponse,
  isDynamicSolver: boolean,
  windowRotQuat: THREE.Quaternion,
  exactLandingWorldPos: THREE.Vector3 | null,
  moonAt: (tMs: number) => MoonState | null,
): TrajectoryCurveData {
  const pts = trajectory.points;
  if (!isDynamicSolver) {
    const ctrl = pts.map((p) => new THREE.Vector3(...eciToScene(p.posKm)).applyQuaternion(windowRotQuat));
    const speeds = pts.map((p) => Math.hypot(p.velKmS[0], p.velKmS[1], p.velKmS[2]));
    const times = pts.map((p) => p.tS);
    return sampleLegWithTelemetry(ctrl, speeds, times, 361);
  }

  const findEv = (name: string, fallback: number) =>
    trajectory.events.find((e) => e.name === name)?.tS ?? fallback;
  const tPark = findEv("parking_orbit", 720);
  const tTli = findEv("tli", pts[0].tS);
  const tLoi = findEv("loi", pts[pts.length - 1].tS * 0.78);
  const tPdi = findEv("descent", pts[pts.length - 1].tS - 720);
  const tLand = pts[pts.length - 1].tS;
  const depMs = Date.parse(trajectory.departureUtc);
  const arrMoonKm = trajectory.moonPosAtArrivalKm;
  const arrMoonVec = new THREE.Vector3(...eciToScene(arrMoonKm));

  const idxTli = Math.max(1, pts.findIndex((p) => p.tS >= tTli));
  const idxLoi = Math.max(idxTli + 2, pts.findIndex((p) => p.tS >= tLoi));

  const pPad = new THREE.Vector3(...eciToScene(pts[0].posKm));
  const pTliRaw = new THREE.Vector3(...eciToScene(pts[idxTli].posKm));
  const vTliRaw = new THREE.Vector3(...eciToScene(pts[idxTli].velKmS));
  const postTliVelKm = pts[Math.min(idxTli + 1, pts.length - 1)].velKmS;
  const vTliPostSpeed = Math.hypot(postTliVelKm[0], postTliVelKm[1], postTliVelKm[2]);
  const vParkSpeed = Math.hypot(pts[idxTli].velKmS[0], pts[idxTli].velKmS[1], pts[idxTli].velKmS[2]);

  // Leg 1 + 2: Earth Ascent + Single Clean Parking Orbit Pass (37 pts -> indices 0..36, 0%..10%)
  const rParkVis = Math.max(pTliRaw.length(), EARTH_R * 1.085);
  const uTli = pTliRaw.clone().normalize();
  const pTliVis = uTli.clone().multiplyScalar(rParkVis);
  const nPark = new THREE.Vector3().crossVectors(pTliRaw, vTliRaw);
  if (nPark.lengthSq() < 1e-8) nPark.set(0, 1, 0);
  nPark.normalize();

  const uPadRaw = pPad.clone().normalize();
  const uPadInPlane = pPad.clone().addScaledVector(nPark, -pPad.dot(nPark));
  const uPad = uPadInPlane.lengthSq() > 1e-6 ? uPadInPlane.normalize() : uTli.clone();
  const wPark = new THREE.Vector3().crossVectors(nPark, uPad).normalize();
  const cosPadTli = THREE.MathUtils.clamp(uPad.dot(uTli), -1, 1);
  const sinPadTli = uTli.dot(wPark);
  const thetaPadToTli = ((Math.atan2(sinPadTli, cosPadTli) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const totalEarthAng = thetaPadToTli + Math.PI * 2;

  const earthPts: THREE.Vector3[] = [];
  const earthSpeeds: number[] = [];
  const earthTimes: number[] = [];
  const earthCount = 37;
  for (let i = 0; i < earthCount; i++) {
    const f = i / (earthCount - 1);
    const r = f < 0.18
      ? THREE.MathUtils.lerp(pPad.length(), rParkVis, smootherstep(f / 0.18))
      : rParkVis;
    const ang = f * totalEarthAng;
    const dirPlane = uPad.clone().multiplyScalar(Math.cos(ang)).addScaledVector(wPark, Math.sin(ang));
    const dir = f < 0.18
      ? uPadRaw.clone().lerp(dirPlane, smootherstep(f / 0.18)).normalize()
      : dirPlane.normalize();
    earthPts.push(dir.multiplyScalar(r));

    let spd = vParkSpeed;
    if (f < 0.18) {
      spd = THREE.MathUtils.lerp(0.42, vParkSpeed, smootherstep(f / 0.18));
    } else if (f > 0.90) {
      spd = THREE.MathUtils.lerp(vParkSpeed, vTliPostSpeed, smootherstep((f - 0.90) / 0.10));
    }
    earthSpeeds.push(spd);
    earthTimes.push(f < 0.18 ? THREE.MathUtils.lerp(0, tPark, f / 0.18) : THREE.MathUtils.lerp(tPark, tTli, (f - 0.18) / 0.82));
  }
  earthPts[0].copy(pPad);
  earthPts[earthPts.length - 1].copy(pTliVis);

  // Leg 3: Cislunar Transfer (idxTli..idxLoi -> 224 pts, indices 36..259, ending at the real Moon at LOI)
  // The real Moon (ephemeris) at a mission time; the API's arrival Moon if the ephemeris is missing.
  const moonSceneAt = (tS: number): THREE.Vector3 => {
    const m = moonAt(depMs + tS * 1000);
    return m ? new THREE.Vector3(...eciToScene(m.moonPosKm)) : arrMoonVec.clone();
  };

  const moonAtLoiState: MoonState = moonAt(depMs + tLoi * 1000) ?? {
    moonPosKm: [...arrMoonKm] as Vec3,
    moonVelKmS: [0, 0, 0],
    moonQuat: [0, 0, 0, 1],
  };
  const moonAtLoiKm = moonAtLoiState.moonPosKm;
  const loiMoonVec = new THREE.Vector3(...eciToScene(moonAtLoiKm));

  const rTliKm = pts[idxTli].posKm;
  const rLoiKm = pts[idxLoi].posKm;
  const spanTliLoiKm = Math.max(
    1,
    Math.hypot(rLoiKm[0] - rTliKm[0], rLoiKm[1] - rTliKm[1], rLoiKm[2] - rTliKm[2]),
  );

  const rLunarVis = MOON_R * 1.085;
  const pLoiRelKm: Vec3 = [
    rLoiKm[0] - moonAtLoiKm[0],
    rLoiKm[1] - moonAtLoiKm[1],
    rLoiKm[2] - moonAtLoiKm[2],
  ];
  const pLoiRelScene = new THREE.Vector3(...eciToScene(pLoiRelKm));
  const uLoiLunar = pLoiRelScene.clone().normalize();
  const pLoiVis = loiMoonVec.clone().addScaledVector(uLoiLunar, rLunarVis);

  const tlRawPts: THREE.Vector3[] = [];
  const tlRawSpeeds: number[] = [];
  const tlRawTimes: number[] = [];
  for (let i = idxTli; i <= idxLoi; i++) {
    const p = pts[i];
    const distFromTliKm = Math.hypot(
      p.posKm[0] - rTliKm[0],
      p.posKm[1] - rTliKm[1],
      p.posKm[2] - rTliKm[2],
    );
    const u = smootherstep(distFromTliKm / spanTliLoiKm);
    const pt = new THREE.Vector3(...eciToScene(p.posKm));
    if (u < 0.06) {
      pt.addScaledVector(pTliVis.clone().sub(pTliRaw), 1 - smootherstep(u / 0.06));
    }
    if (u > 0.94) {
      const targetOffset = uLoiLunar.clone().multiplyScalar(rLunarVis - pLoiRelScene.length());
      pt.addScaledVector(targetOffset, smootherstep((u - 0.94) / 0.06));
    }
    tlRawPts.push(pt);

    const vSrc = i === idxTli ? postTliVelKm : p.velKmS;
    const eciSpd = Math.hypot(vSrc[0], vSrc[1], vSrc[2]);
    const moonRelSpd = Math.hypot(
      vSrc[0] - moonAtLoiState.moonVelKmS[0],
      vSrc[1] - moonAtLoiState.moonVelKmS[1],
      vSrc[2] - moonAtLoiState.moonVelKmS[2],
    );
    const spd = u > 0.72 ? THREE.MathUtils.lerp(eciSpd, moonRelSpd, smootherstep((u - 0.72) / 0.28)) : eciSpd;
    tlRawSpeeds.push(spd);
    tlRawTimes.push(p.tS);
  }
  tlRawPts[0].copy(pTliVis);
  tlRawPts[tlRawPts.length - 1].copy(pLoiVis);
  const cislunarData = sampleLegWithTelemetry(tlRawPts, tlRawSpeeds, tlRawTimes, 224);

  // Leg 4 + Leg 5: Great-circle Lunar Capture Orbit (72%..86%) + Powered Descent (86%..100%)
  const vLoiRelKm: Vec3 = [
    pts[idxLoi].velKmS[0] - moonAtLoiState.moonVelKmS[0],
    pts[idxLoi].velKmS[1] - moonAtLoiState.moonVelKmS[1],
    pts[idxLoi].velKmS[2] - moonAtLoiState.moonVelKmS[2],
  ];
  const vLoiRelScene = new THREE.Vector3(...eciToScene(vLoiRelKm));
  const uSite = exactLandingWorldPos
    ? exactLandingWorldPos.clone().sub(arrMoonVec).normalize()
    : uLoiLunar.clone().negate();

  const nLunar = new THREE.Vector3().crossVectors(uLoiLunar, uSite);
  if (nLunar.lengthSq() < 1e-6) {
    nLunar.crossVectors(pLoiRelScene, vLoiRelScene);
  }
  if (nLunar.lengthSq() < 1e-8) nLunar.set(0, 1, 0);
  nLunar.normalize();
  const wLunar = new THREE.Vector3().crossVectors(nLunar, uLoiLunar).normalize();
  if (wLunar.dot(vLoiRelScene) < 0) {
    nLunar.negate();
    wLunar.negate();
  }
  const cosSite = THREE.MathUtils.clamp(uLoiLunar.dot(uSite), -1, 1);
  const sinSite = uSite.dot(wLunar);
  let thetaToSite = ((Math.atan2(sinSite, cosSite) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  if (thetaToSite < 0.65 * Math.PI) thetaToSite += Math.PI * 2;
  const thetaPdi = thetaToSite - 0.35 * Math.PI;

  const lunarPts: THREE.Vector3[] = [];
  const lunarSpeeds: number[] = [];
  const lunarTimes: number[] = [];
  const lunarCount = 51;
  for (let i = 0; i < lunarCount; i++) {
    const f = i / (lunarCount - 1);
    const mVec = moonSceneAt(THREE.MathUtils.lerp(tLoi, tPdi, f));
    const ang = f * thetaPdi;
    const dir = uLoiLunar.clone().multiplyScalar(Math.cos(ang)).addScaledVector(wLunar, Math.sin(ang));
    lunarPts.push(mVec.addScaledVector(dir, rLunarVis));
    lunarSpeeds.push(1.63);
    lunarTimes.push(THREE.MathUtils.lerp(tLoi, tPdi, f));
  }

  // Leg 5: Guided Powered Descent riding M(0.86..1.00) -> hover over landing site -> vertical touchdown
  const descPts: THREE.Vector3[] = [];
  const descSpeeds: number[] = [];
  const descTimes: number[] = [];
  const descCount = 51;
  const hoverR = MOON_R * 1.022;
  for (let i = 0; i < descCount; i++) {
    const f = i / (descCount - 1);
    const mVec = moonSceneAt(THREE.MathUtils.lerp(tPdi, tLand, f));
    const fHoriz = f < 0.78 ? 1 - Math.pow(1 - f / 0.78, 2.2) : 1.0;
    const ang = THREE.MathUtils.lerp(thetaPdi, thetaToSite, fHoriz);
    const rDesc =
      f < 0.78
        ? THREE.MathUtils.lerp(rLunarVis, hoverR, smootherstep(f / 0.78))
        : THREE.MathUtils.lerp(hoverR, MOON_R, smootherstep((f - 0.78) / 0.22));
    const dir = uLoiLunar.clone().multiplyScalar(Math.cos(ang)).addScaledVector(wLunar, Math.sin(ang));
    const pt = mVec.addScaledVector(dir, rDesc);
    if (i === descCount - 1 && exactLandingWorldPos) {
      pt.copy(exactLandingWorldPos);
    }
    descPts.push(pt);
    descSpeeds.push(i === descCount - 1 ? 0 : 1.63 * (1 - smootherstep(f)));
    descTimes.push(THREE.MathUtils.lerp(tPdi, tLand, f));
  }

  return {
    points: [
      ...earthPts,
      ...cislunarData.points.slice(1),
      ...lunarPts.slice(1),
      ...descPts.slice(1),
    ],
    speedsKmS: [
      ...earthSpeeds,
      ...cislunarData.speedsKmS.slice(1),
      ...lunarSpeeds.slice(1),
      ...descSpeeds.slice(1),
    ],
    timesS: [
      ...earthTimes,
      ...cislunarData.timesS.slice(1),
      ...lunarTimes.slice(1),
      ...descTimes.slice(1),
    ],
  };
}

/**
 * Build a LineSegments object whose dash lengths are proportional to local spacecraft velocity
 * and scaled cleanly for Earth orbit, Cislunar transit, and Lunar orbit/descent.
 */
function buildVelocityDashLine(curveData: TrajectoryCurveData): THREE.LineSegments | null {
  const { points, speedsKmS } = curveData;
  if (points.length < 2) return null;

  // Subdivide curved orbital sections (p < 0.11 or p >= 0.71) by 3x so dashes follow circles cleanly
  const densePts: THREE.Vector3[] = [];
  const denseSpeeds: number[] = [];
  const denseFracs: number[] = [];
  const maxIdx = points.length - 1;

  for (let i = 0; i < maxIdx; i++) {
    const f0 = i / maxIdx;
    const f1 = (i + 1) / maxIdx;
    const sub = f0 < 0.11 || f0 >= 0.71 ? 3 : 1;
    for (let kStep = 0; kStep < sub; kStep++) {
      const a = kStep / sub;
      densePts.push(points[i].clone().lerp(points[i + 1], a));
      denseSpeeds.push(THREE.MathUtils.lerp(speedsKmS[i] ?? 1, speedsKmS[i + 1] ?? 1, a));
      denseFracs.push(THREE.MathUtils.lerp(f0, f1, a));
    }
  }
  densePts.push(points[maxIdx].clone());
  denseSpeeds.push(speedsKmS[maxIdx] ?? 0);
  denseFracs.push(1);

  const cumLen = new Float64Array(densePts.length);
  for (let i = 1; i < densePts.length; i++) {
    cumLen[i] = cumLen[i - 1] + densePts[i].distanceTo(densePts[i - 1]);
  }
  const totalLen = cumLen[cumLen.length - 1];
  if (totalLen < 1e-6) return null;

  const sampleAtS = (sTarget: number) => {
    const s = Math.max(0, Math.min(totalLen, sTarget));
    let lo = 0;
    let hi = cumLen.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cumLen[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    const segLen = Math.max(1e-9, cumLen[lo + 1] - cumLen[lo]);
    const t = THREE.MathUtils.clamp((s - cumLen[lo]) / segLen, 0, 1);
    return {
      idx: lo,
      pt: densePts[lo].clone().lerp(densePts[lo + 1], t),
      vKmS: THREE.MathUtils.lerp(denseSpeeds[lo], denseSpeeds[lo + 1], t),
      pFrac: THREE.MathUtils.lerp(denseFracs[lo], denseFracs[lo + 1], t),
    };
  };

  const verts: number[] = [];
  let s = 0;
  let iter = 0;
  while (s < totalLen - 1e-4 && iter < 8000) {
    iter++;
    const st = sampleAtS(s);
    let dashLen: number;
    let gapRatio: number;
    if (st.pFrac < 0.10) {
      dashLen = THREE.MathUtils.clamp(0.14 * st.vKmS, 0.22, 1.15);
      gapRatio = 0.42;
    } else if (st.pFrac < 0.72) {
      dashLen = THREE.MathUtils.clamp(0.78 * st.vKmS, 0.65, 8.5);
      gapRatio = 0.42;
    } else {
      dashLen = THREE.MathUtils.clamp(0.15 * st.vKmS, 0.035, 0.26);
      gapRatio = 0.45;
    }
    const sEnd = Math.min(totalLen, s + dashLen);
    const en = sampleAtS(sEnd);

    let prev = st.pt;
    for (let kIdx = st.idx + 1; kIdx <= en.idx; kIdx++) {
      if (cumLen[kIdx] > s + 1e-6 && cumLen[kIdx] < sEnd - 1e-6) {
        const midPt = densePts[kIdx];
        verts.push(prev.x, prev.y, prev.z, midPt.x, midPt.y, midPt.z);
        prev = midPt;
      }
    }
    if (prev.distanceToSquared(en.pt) > 1e-10) {
      verts.push(prev.x, prev.y, prev.z, en.pt.x, en.pt.y, en.pt.z);
    }

    s = sEnd + dashLen * gapRatio;
  }

  if (verts.length < 6) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  const mat = new THREE.LineBasicMaterial({
    color: "#ffffff",
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geom, mat);
  lines.frustumCulled = false;
  lines.renderOrder = 1;
  return lines;
}

/** Convert Moon-fixed coordinates [x, y, z] km into scene group local coordinates. */
function moonFixedToGroup([x, y, z]: Vec3): Vec3 {
  return [x * k, z * k, -y * k];
}

type RgbStop = [number, number, number, number]; // [t, r, g, b]

const LAYER_RAMPS: Record<Exclude<SpaceLayerOverlay, "none">, RgbStop[]> = {
  risk: [
    [0.0, 34, 197, 94],
    [0.5, 234, 179, 8],
    [1.0, 239, 68, 68],
  ],
  illumination: [
    [0.0, 15, 23, 42],
    [0.55, 245, 158, 11],
    [1.0, 254, 240, 138],
  ],
  earth_visibility: [
    [0.0, 30, 27, 75],
    [0.55, 37, 99, 235],
    [1.0, 56, 189, 248],
  ],
  slope: [
    [0.0, 16, 185, 129],
    [0.65, 249, 115, 22],
    [1.0, 220, 38, 38],
  ],
  elevation: [
    [0.0, 49, 46, 129],
    [0.45, 14, 165, 233],
    [0.8, 253, 224, 71],
    [1.0, 255, 255, 255],
  ],
};

function sampleRamp(stops: RgbStop[], tRaw: number): [number, number, number] {
  const t = THREE.MathUtils.clamp(tRaw, 0, 1);
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [
        Math.round(a[1] + (b[1] - a[1]) * f),
        Math.round(a[2] + (b[2] - a[2]) * f),
        Math.round(a[3] + (b[3] - a[3]) * f),
      ];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

interface LunarLayerOptions {
  slopeGrid?: Float32Array | null;
  subSolar?: LatLon | null;
  subEarth?: LatLon | null;
}

/** Equirectangular lunar data/risk heatmap texture backed by LOLA slopes & live solar/Earth vectors. */
function createLunarLayerTexture(
  layer: SpaceLayerOverlay,
  sites: Site[],
  options?: LunarLayerOptions,
): THREE.CanvasTexture | null {
  if (layer === "none" || typeof document === "undefined") return null;

  const gw = 360;
  const gh = 180;
  const gridCanvas = document.createElement("canvas");
  gridCanvas.width = gw;
  gridCanvas.height = gh;
  const gCtx = gridCanvas.getContext("2d");
  if (!gCtx) return null;

  const img = gCtx.createImageData(gw, gh);
  const data = img.data;
  const stops = LAYER_RAMPS[layer];
  const rad = Math.PI / 180;
  const slopeGrid = options?.slopeGrid ?? null;
  const subSolar = options?.subSolar ?? null;
  const subEarth = options?.subEarth ?? null;

  const seLat = (subEarth?.latDeg ?? 0) * rad;
  const seLon = (subEarth?.lonDeg ?? 0) * rad;
  const sinSeLat = Math.sin(seLat);
  const cosSeLat = Math.cos(seLat);

  const ssLat = (subSolar?.latDeg ?? 0) * rad;
  const ssLon = (subSolar?.lonDeg ?? 0) * rad;
  const sinSsLat = Math.sin(ssLat);
  const cosSsLat = Math.cos(ssLat);

  // Approximate lunar maria & South Pole-Aitken basin centers for elevation & fallback topography
  const basins = [
    { lat: 35, lon: -16, sig: 24, w: 0.9 }, // Mare Imbrium
    { lat: 28, lon: 18, sig: 17, w: 0.85 }, // Mare Serenitatis
    { lat: 8, lon: 31, sig: 18, w: 0.9 }, // Mare Tranquillitatis
    { lat: 18, lon: -52, sig: 28, w: 0.85 }, // Oceanus Procellarum
    { lat: -15, lon: 34, sig: 14, w: 0.7 }, // Mare Nectaris
    { lat: 17, lon: 59, sig: 12, w: 0.75 }, // Mare Crisium
  ];

  for (let py = 0; py < gh; py++) {
    const latDeg = 90 - ((py + 0.5) / gh) * 180;
    const lat = latDeg * rad;
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);

    for (let px = 0; px < gw; px++) {
      const lonDeg = ((px + 0.5) / gw) * 360 - 180;
      const lon = lonDeg * rad;
      const sinLon = Math.sin(lon);
      const cosLon = Math.cos(lon);

      const nx = cosLat * cosLon;
      const ny = cosLat * sinLon;
      const nz = sinLat;
      const macroNoise =
        0.5 +
        0.22 * Math.sin(nx * 4.3 + ny * 3.1) +
        0.16 * Math.cos(ny * 7.2 - nz * 5.8) +
        0.12 * Math.sin(nz * 13.5 + nx * 9.7);

      let maria = 0;
      for (let b = 0; b < basins.length; b++) {
        const bs = basins[b];
        const bLat = bs.lat * rad;
        const bLon = bs.lon * rad;
        const cosD = THREE.MathUtils.clamp(
          sinLat * Math.sin(bLat) + cosLat * Math.cos(bLat) * Math.cos(lon - bLon),
          -1,
          1,
        );
        const deg = Math.acos(cosD) / rad;
        maria = Math.max(maria, bs.w * Math.exp(-(deg * deg) / (2 * bs.sig * bs.sig)));
      }

      const spaCos = THREE.MathUtils.clamp(
        sinLat * Math.sin(-53 * rad) + cosLat * Math.cos(-53 * rad) * Math.cos(lon - -169 * rad),
        -1,
        1,
      );
      const spaDeg = Math.acos(spaCos) / rad;
      const spa = Math.exp(-(spaDeg * spaDeg) / (2 * 28 * 28));

      // Direct Earth visibility with optical libration
      const earthDot = sinLat * sinSeLat + cosLat * cosSeLat * Math.cos(lon - seLon);
      const earthVis = THREE.MathUtils.smoothstep(earthDot, -0.14, 0.14);

      // Real LOLA slope when loaded, with analytic basin/highland fallback
      const polarFactor = Math.max(0, (Math.abs(latDeg) - 70) / 20);
      const ridgeVar = 0.5 + 0.5 * Math.sin(lon * 6 + lat * 12);
      const cellIdx = py * gw + px;
      const slopeNorm =
        slopeGrid && cellIdx < slopeGrid.length
          ? slopeGrid[cellIdx]
          : THREE.MathUtils.clamp(
              0.46 - 0.34 * maria + 0.22 * (1 - cosLon) * 0.5 + 0.28 * polarFactor * (0.4 + 0.6 * ridgeVar) + 0.14 * (macroNoise - 0.5),
              0.04,
              0.98,
            );

      // Solar illumination fraction [0..1] (instantaneous subSolar + polar shadow relief)
      const polarDarkPockets = polarFactor * (0.55 - 0.85 * Math.sin(lon * 5 + 0.7) * Math.cos(lat * 18));
      const illumNorm = subSolar
        ? (() => {
            const sunDot = sinLat * sinSsLat + cosLat * cosSsLat * Math.cos(lon - ssLon);
            const instantSun = THREE.MathUtils.smoothstep(sunDot, -0.05, 0.28);
            return THREE.MathUtils.clamp(
              instantSun * (1 - 0.18 * slopeNorm - 0.32 * Math.max(0, polarDarkPockets)) + 0.05 * polarFactor,
              0.04,
              0.98,
            );
          })()
        : THREE.MathUtils.clamp(
            0.74 - 0.14 * (Math.abs(latDeg) / 90) * 0.4 + 0.12 * (macroNoise - 0.5) - Math.max(0, polarDarkPockets),
            0.05,
            0.96,
          );

      // Elevation normalized [0..1]
      const elevNorm = THREE.MathUtils.clamp(
        0.54 - 0.28 * maria - 0.36 * spa + 0.18 * (1 - earthVis) + 0.16 * (macroNoise - 0.5),
        0.02,
        0.98,
      );

      // Composite Risk [0..1] (lower = safer)
      const riskNorm = THREE.MathUtils.clamp(
        0.38 * slopeNorm + 0.32 * (1 - earthVis) + 0.3 * (1 - illumNorm),
        0.05,
        0.96,
      );

      const val =
        layer === "risk"
          ? riskNorm
          : layer === "illumination"
            ? illumNorm
            : layer === "earth_visibility"
              ? earthVis
              : layer === "slope"
                ? slopeNorm
                : elevNorm;

      const idx = cellIdx * 4;
      if (layer === "risk") {
        // Risk scoring scale on viability (1 - risk): red transparent -> yellow -> green solid.
        const [r, g, b, alpha] = riskScaleRgba(1 - riskNorm);
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = Math.round(alpha * 255);
      } else {
        const [r, g, b] = sampleRamp(stops, val);
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }
  }
  gCtx.putImageData(img, 0, 0);

  const w = 1024;
  const h = 512;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(gridCanvas, 0, 0, w, h);
  drawLayerDecorations(ctx, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/** Equirectangular overlay from a server-rendered map image (lon -180..180 left→right, north up). */
function createImageLayerTexture(image: HTMLImageElement): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const w = 2048;
  const h = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(image, 0, 0, w, h);
  drawLayerDecorations(ctx, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

function drawLayerDecorations(ctx: CanvasRenderingContext2D, w: number, h: number) {
  // Subtle lat/lon GIS graticule lines (every 30 deg)
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  for (let lon = -150; lon <= 150; lon += 30) {
    const x = ((lon + 180) / 360) * w;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = ((90 - lat) / 180) * h;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Highlight Near/Far terminator (±90° lon) and Equator
  ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
  ctx.setLineDash([6, 6]);
  for (const boundLon of [-90, 90]) {
    const bx = ((boundLon + 180) / 360) * w;
    ctx.beginPath();
    ctx.moveTo(bx, 0);
    ctx.lineTo(bx, h);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * Close a one-month ring whose two ends do not quite meet: both ends move halfway toward each other.
 * Points with index fraction in [pinFrom, pinTo] stay exactly where they are (the flight's stretch,
 * so the ring keeps lying on the Moon's trail); the shift grows as a cubic toward each end.
 * Without a pinned stretch the middle point is the only fixed one, as before.
 */
function closeLoopBothEnds(points: Vec3[], pinFrom = 0.5, pinTo = 0.5): Vec3[] {
  const n = points.length;
  if (n < 2) return points;
  const a = points[0];
  const b = points[n - 1];
  const half: Vec3 = [(b[0] - a[0]) / 2, (b[1] - a[1]) / 2, (b[2] - a[2]) / 2];
  return points.map((p, i) => {
    const s = i / (n - 1);
    const w =
      s < pinFrom ? Math.pow((pinFrom - s) / pinFrom, 3) : s > pinTo ? -Math.pow((s - pinTo) / (1 - pinTo), 3) : 0;
    return [p[0] + half[0] * w, p[1] + half[1] * w, p[2] + half[2] * w];
  });
}

/** The orbit ring is exact (not bent to close the loop) between these index fractions: 0.1 .. 0.9. */
const RING_EXACT_FROM = 0.1;

/** Segments of the Moon's trail over the flight; the orbit ring samples the same instants. */
const MOON_TRAIL_SEGS = 96;

/** Largest gap between ephemeris samples that is interpolated (see moonAt); wider gaps use the model. */
const MAX_SAMPLE_GAP_MS = 3 * 3_600_000;

/** Smooth orbital radius blending between departure radius `ra` and arrival radius `rb` over central angle `omega`. */
function orbitRadiusAtAngle(theta: number, ra: number, rb: number, omega: number): number {
  const twoPi = Math.PI * 2;
  const ang = ((theta % twoPi) + twoPi) % twoPi;
  if (omega < 1e-4 || omega > twoPi - 1e-4) return ra;
  if (ang <= omega) {
    return ra + (rb - ra) * 0.5 * (1 - Math.cos((Math.PI * ang) / Math.max(1e-4, omega)));
  }
  return rb + (ra - rb) * 0.5 * (1 - Math.cos((Math.PI * (ang - omega)) / Math.max(1e-4, twoPi - omega)));
}

/** Interpolate along the exact orbital ring between `from` and `to`. */
function slerpOrbitPosition(from: Vec3, to: Vec3, t: number): Vec3 {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const ra = a.length();
  const rb = b.length();
  if (ra < 1e-6 || rb < 1e-6) {
    return [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t,
      from[2] + (to[2] - from[2]) * t,
    ];
  }
  const ua = a.clone().divideScalar(ra);
  const ub = b.clone().divideScalar(rb);
  const dot = THREE.MathUtils.clamp(ua.dot(ub), -1, 1);
  const omega = Math.acos(dot);
  let dir: THREE.Vector3;
  if (omega < 1e-4) {
    dir = ua.lerp(ub, t).normalize();
  } else {
    const sinOmega = Math.sin(omega);
    const w1 = Math.sin((1 - t) * omega) / sinOmega;
    const w2 = Math.sin(t * omega) / sinOmega;
    dir = ua.multiplyScalar(w1).addScaledVector(ub, w2);
  }
  const r = orbitRadiusAtAngle(t * omega, ra, rb, omega);
  dir.multiplyScalar(r);
  return [dir.x, dir.y, dir.z];
}

interface CameraRigProps {
  focus: SpaceCameraFocus;
  moonPos: Vec3;
  departureMoonPos: Vec3;
  arrivalMoonPos: Vec3 | null;
  sunPos: Vec3;
  orbitNormal: Vec3;
  trajectoryProgress: number;
  timeIndex: number;
  selectedSiteId?: string | null;
  trajectoryKey: string;
  moonSiteNormal: Vec3 | null;
  arrivalSiteNormal: Vec3 | null;
  shipPos: Vec3 | null;
  hasBodies: boolean;
}

const TRANSITION_DURATION_S = 1.15;

function smootherstep(t: number): number {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/** Smooth CameraRig using log-distance + spherical direction + scale-matched target interpolation. */
function CameraRig({
  focus,
  moonPos,
  departureMoonPos,
  arrivalMoonPos,
  sunPos,
  orbitNormal,
  trajectoryProgress,
  timeIndex,
  selectedSiteId,
  trajectoryKey,
  moonSiteNormal,
  arrivalSiteNormal,
  shipPos,
  hasBodies,
}: CameraRigProps) {
  const { camera, size } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const autoFramingRef = useRef(true);
  const pendingTransitionRef = useRef(false);
  const transitioningRef = useRef(false);
  const transitionElapsedRef = useRef(0);
  const startTargetRef = useRef(new THREE.Vector3());
  const startDirRef = useRef(new THREE.Vector3(0, 0, 1));
  const startRRef = useRef(5);
  const snappedInitialBodiesRef = useRef(false);
  const prevMoonPosRef = useRef<Vec3>(moonPos);
  const prevKeyRef = useRef<string>(`${focus}:${timeIndex}:${selectedSiteId ?? ""}:${trajectoryKey}`);

  const latestRef = useRef({
    focus,
    moonPos,
    departureMoonPos,
    arrivalMoonPos,
    sunPos,
    orbitNormal,
    trajectoryProgress,
    moonSiteNormal,
    arrivalSiteNormal,
    shipPos,
  });
  latestRef.current = {
    focus,
    moonPos,
    departureMoonPos,
    arrivalMoonPos,
    sunPos,
    orbitNormal,
    trajectoryProgress,
    moonSiteNormal,
    arrivalSiteNormal,
    shipPos,
  };

  function computeDesiredPose(outCamPos: THREE.Vector3, outTarget: THREE.Vector3): void {
    const cur = latestRef.current;
    const moonVec = new THREE.Vector3(...cur.moonPos);
    const sunVec = new THREE.Vector3(...cur.sunPos);
    const normalVec = new THREE.Vector3(...cur.orbitNormal).normalize();
    if (normalVec.y < 0) normalVec.negate();

    if (cur.focus === "moon") {
      if (cur.moonSiteNormal) {
        const siteDir = new THREE.Vector3(...cur.moonSiteNormal).normalize();
        const refUp = Math.abs(siteDir.y) > 0.92 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
        const right = new THREE.Vector3().crossVectors(refUp, siteDir);
        if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
        right.normalize();
        const up = new THREE.Vector3().crossVectors(siteDir, right).normalize();

        outCamPos
          .copy(moonVec)
          .addScaledVector(siteDir, 4.65)
          .addScaledVector(up, 0.42)
          .addScaledVector(right, 0.25);
        outTarget.copy(moonVec).addScaledVector(siteDir, MOON_R * 0.28);
        return;
      }

      // Fallback real Moon view looking past its limb toward Earth & Sun
      const toEarth = moonVec.clone().negate().normalize();
      const toSun = sunVec.clone().sub(moonVec).normalize();
      const lookDir = toEarth.clone().addScaledVector(toSun, 0.38).normalize();
      const worldUp = new THREE.Vector3(0, 1, 0);
      const right = new THREE.Vector3().crossVectors(lookDir, worldUp);
      if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
      right.normalize();
      const up = new THREE.Vector3().crossVectors(right, lookDir).normalize();

      outCamPos
        .copy(moonVec)
        .addScaledVector(lookDir, -5.1)
        .addScaledVector(right, 1.35)
        .addScaledVector(up, 0.85);
      outTarget
        .copy(moonVec)
        .addScaledVector(lookDir, 0.85)
        .addScaledVector(right, 0.72);
      return;
    }

    if (cur.focus === "arrival") {
      const p = THREE.MathUtils.clamp(cur.trajectoryProgress, 0, 1);
      const siteNorm = cur.arrivalSiteNormal ?? cur.moonSiteNormal;
      const siteDir = siteNorm
        ? new THREE.Vector3(...siteNorm).normalize()
        : moonVec.clone().negate().normalize();
      const refUp = Math.abs(siteDir.y) > 0.92 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
      const right = new THREE.Vector3().crossVectors(refUp, siteDir);
      if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
      right.normalize();
      const up = new THREE.Vector3().crossVectors(siteDir, right).normalize();

      if (p <= 0.001) {
        const arrVec = cur.arrivalMoonPos ? new THREE.Vector3(...cur.arrivalMoonPos) : moonVec;
        outCamPos
          .copy(arrVec)
          .addScaledVector(siteDir, 6.0)
          .addScaledVector(up, 0.72)
          .addScaledVector(right, 0.48);
        outTarget.copy(arrVec).addScaledVector(siteDir, MOON_R * 0.25);
        return;
      }

      // Anchor directly to moving Moon M(p) while swinging smoothly from approach corridor to oblique landing view
      const depVec = new THREE.Vector3(...cur.departureMoonPos);
      const toApproaching = depVec.clone().sub(moonVec);
      if (toApproaching.lengthSq() < 1e-4) toApproaching.copy(moonVec).negate();
      toApproaching.normalize();
      const toEarth = moonVec.clone().negate().normalize();
      const side = new THREE.Vector3().crossVectors(toEarth, normalVec);
      if (side.lengthSq() < 1e-4) side.set(0, 0, 1);
      side.normalize();

      const approachDir = toApproaching
        .clone()
        .multiplyScalar(0.55)
        .addScaledVector(toEarth, 0.45)
        .addScaledVector(normalVec, 0.38)
        .addScaledVector(side, 0.42)
        .normalize();
      const siteViewDir = siteDir
        .clone()
        .multiplyScalar(0.76)
        .addScaledVector(up, 0.36)
        .addScaledVector(right, 0.54)
        .normalize();
      const dirBlend = smootherstep((p - 0.44) / 0.34);
      const viewDir = approachDir.lerp(siteViewDir, dirBlend).normalize();

      let dist: number;
      if (p < 0.72) {
        dist = THREE.MathUtils.lerp(22.0, 7.4, smootherstep((p - 0.44) / 0.28));
      } else if (p < 0.86) {
        dist = THREE.MathUtils.lerp(7.4, 5.0, smootherstep((p - 0.72) / 0.14));
      } else {
        dist = THREE.MathUtils.lerp(5.0, 3.55, smootherstep((p - 0.86) / 0.14));
      }

      const targetRadius = MOON_R * THREE.MathUtils.lerp(0.28, 0.82, smootherstep((p - 0.72) / 0.28));
      outTarget.copy(moonVec).addScaledVector(siteDir, targetRadius);
      if (p < 0.72 && cur.shipPos) {
        const shipOffset = new THREE.Vector3(...cur.shipPos).sub(moonVec);
        if (shipOffset.length() > 12) shipOffset.setLength(12);
        outTarget.addScaledVector(shipOffset, 0.28 * (1 - smootherstep((p - 0.44) / 0.26)));
      }

      outCamPos.copy(moonVec).addScaledVector(viewDir, dist);
      return;
    }

    // Full trajectory view: guaranteed left-to-right framing of Earth, transfer arch, departure & arrival Moons.
    const depMoon = new THREE.Vector3(...cur.departureMoonPos);
    const refMoon = cur.arrivalMoonPos ? new THREE.Vector3(...cur.arrivalMoonPos) : moonVec;
    const midMoon = depMoon.clone().lerp(refMoon, 0.5);
    const earthToMoon = midMoon.lengthSq() > 1e-4 ? midMoon.clone().normalize() : new THREE.Vector3(1, 0, 0);
    const upAxis = normalVec.clone().lerp(new THREE.Vector3(0, 1, 0), 0.35).normalize();
    const frontSide = new THREE.Vector3().crossVectors(earthToMoon, normalVec);
    if (frontSide.lengthSq() < 1e-4) frontSide.set(0, 0, 1);
    frontSide.normalize();

    const worldUp = new THREE.Vector3(0, 1, 0);
    let camDir = upAxis.clone().multiplyScalar(0.68).addScaledVector(frontSide, 0.73).normalize();
    let screenRight = new THREE.Vector3().crossVectors(worldUp, camDir);
    if (screenRight.lengthSq() < 1e-4) screenRight.set(1, 0, 0);
    screenRight.normalize();

    if (screenRight.dot(earthToMoon) < 0) {
      frontSide.negate();
      camDir = upAxis.clone().multiplyScalar(0.68).addScaledVector(frontSide, 0.73).normalize();
      screenRight = new THREE.Vector3().crossVectors(worldUp, camDir);
      if (screenRight.lengthSq() < 1e-4) screenRight.set(1, 0, 0);
      screenRight.normalize();
    }

    const screenUp = new THREE.Vector3().crossVectors(camDir, screenRight).normalize();
    const geomCenter = midMoon.clone().multiplyScalar(0.48);
    const bounds = [
      new THREE.Vector3(0, 0, 0),
      depMoon,
      refMoon,
      moonVec,
      midMoon.clone().multiplyScalar(0.52).addScaledVector(frontSide, -65),
      midMoon.clone().multiplyScalar(0.52).addScaledVector(frontSide, 65),
    ];

    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const pt of bounds) {
      const rel = pt.clone().sub(geomCenter);
      const px = rel.dot(screenRight);
      const py = rel.dot(screenUp);
      if (px < xMin) xMin = px;
      if (px > xMax) xMax = px;
      if (py < yMin) yMin = py;
      if (py > yMax) yMax = py;
    }

    const boxCenter = geomCenter
      .clone()
      .addScaledVector(screenRight, (xMin + xMax) * 0.5)
      .addScaledVector(screenUp, (yMin + yMax) * 0.5);
    const halfW = (xMax - xMin) * 0.5 + 48;
    const halfH = (yMax - yMin) * 0.5 + 48;

    const aspect = Math.max(0.85, size.width / Math.max(1, size.height));
    const tanHalfFov = Math.tan((27 * Math.PI) / 180);
    const panelFrac = size.width > 760 ? Math.min(0.28, 336 / size.width) : 0;
    const distH = halfW / (tanHalfFov * aspect * (1 - panelFrac) * 0.78);
    const distV = halfH / (tanHalfFov * 0.76);
    const camDist = Math.max(360, distH, distV);

    outTarget
      .copy(boxCenter)
      .addScaledVector(screenRight, camDist * tanHalfFov * aspect * panelFrac);
    outCamPos.copy(outTarget).addScaledVector(camDir, camDist);
  }

  useEffect(() => {
    const key = `${focus}:${timeIndex}:${selectedSiteId ?? ""}:${trajectoryKey}`;
    if (key !== prevKeyRef.current) {
      prevKeyRef.current = key;
      pendingTransitionRef.current = true;
      autoFramingRef.current = true;
    }
  }, [focus, timeIndex, selectedSiteId, trajectoryKey]);

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!controls) return;

    const desiredCamPos = new THREE.Vector3();
    const desiredTarget = new THREE.Vector3();
    computeDesiredPose(desiredCamPos, desiredTarget);

    const cur = latestRef.current;

    if (hasBodies && !snappedInitialBodiesRef.current) {
      snappedInitialBodiesRef.current = true;
      camera.position.copy(desiredCamPos);
      controls.target.copy(desiredTarget);
      controls.update();
      prevMoonPosRef.current = cur.moonPos;
      pendingTransitionRef.current = false;
      transitioningRef.current = false;
      autoFramingRef.current = true;
      return;
    }

    let triggeredTransition = false;
    if (pendingTransitionRef.current) {
      pendingTransitionRef.current = false;
      triggeredTransition = true;
      startTargetRef.current.copy(controls.target);
      const offset = camera.position.clone().sub(controls.target);
      const r0 = Math.max(0.5, offset.length());
      startRRef.current = r0;
      startDirRef.current.copy(offset).divideScalar(r0);
      transitionElapsedRef.current = 0;
      transitioningRef.current = true;
      autoFramingRef.current = true;
    }

    // Zero-lag co-moving lunar anchor whenever the camera is focused on the Moon or lunar arrival
    const prev = prevMoonPosRef.current;
    const dx = cur.moonPos[0] - prev[0];
    const dy = cur.moonPos[1] - prev[1];
    const dz = cur.moonPos[2] - prev[2];
    prevMoonPosRef.current = cur.moonPos;

    if (!triggeredTransition && (cur.focus === "moon" || cur.focus === "arrival") && (dx !== 0 || dy !== 0 || dz !== 0)) {
      camera.position.x += dx;
      camera.position.y += dy;
      camera.position.z += dz;
      controls.target.x += dx;
      controls.target.y += dy;
      controls.target.z += dz;
      if (transitioningRef.current) {
        startTargetRef.current.x += dx;
        startTargetRef.current.y += dy;
        startTargetRef.current.z += dz;
      }
    }

    const safeDt = Math.min(delta, 0.08);
    if (transitioningRef.current) {
      transitionElapsedRef.current = Math.min(
        TRANSITION_DURATION_S,
        transitionElapsedRef.current + safeDt,
      );
      const eased = smootherstep(transitionElapsedRef.current / TRANSITION_DURATION_S);

      const desiredOffset = desiredCamPos.clone().sub(desiredTarget);
      const desiredR = Math.max(0.5, desiredOffset.length());
      const desiredDir = desiredOffset.divideScalar(desiredR);

      const rLog = Math.exp(
        THREE.MathUtils.lerp(Math.log(startRRef.current), Math.log(desiredR), eased),
      );
      const rLin = THREE.MathUtils.lerp(startRRef.current, desiredR, eased);
      const r = desiredR < startRRef.current ? THREE.MathUtils.lerp(rLog, rLin, 0.38) : rLog;

      const dot = startDirRef.current.dot(desiredDir);
      const qDelta = new THREE.Quaternion();
      if (dot < -0.999) {
        const ortho =
          Math.abs(startDirRef.current.x) < 0.9
            ? new THREE.Vector3(1, 0, 0)
            : new THREE.Vector3(0, 1, 0);
        const axis = ortho.cross(startDirRef.current).normalize();
        qDelta.setFromAxisAngle(axis, Math.PI);
      } else {
        qDelta.setFromUnitVectors(startDirRef.current, desiredDir);
      }
      const qStep = new THREE.Quaternion().slerp(qDelta, eased);
      const dir = startDirRef.current.clone().applyQuaternion(qStep).normalize();

      const rDiff = desiredR - startRRef.current;
      const targetAlpha = THREE.MathUtils.clamp(
        Math.abs(rDiff) > 15 ? (r - startRRef.current) / rDiff : eased,
        0,
        1,
      );
      controls.target.lerpVectors(startTargetRef.current, desiredTarget, targetAlpha);
      camera.position.copy(controls.target).addScaledVector(dir, r);

      if (transitionElapsedRef.current >= TRANSITION_DURATION_S) {
        transitioningRef.current = false;
      }
    } else if (autoFramingRef.current) {
      const alpha = 1 - Math.exp(-8.5 * safeDt);
      camera.position.lerp(desiredCamPos, alpha);
      controls.target.lerp(desiredTarget, alpha);
    }

    controls.update();
  });

  return (
    <OrbitControls
      ref={controlsRef}
      enablePan={true}
      enableDamping
      dampingFactor={0.08}
      minDistance={2.2}
      maxDistance={2400}
      onStart={() => {
        autoFramingRef.current = false;
        transitioningRef.current = false;
      }}
    />
  );
}

/** On-screen size of the (exaggerated) spacecraft model for a given camera distance. */
function rocketDisplayScale(cameraDistance: number): number {
  return THREE.MathUtils.clamp(cameraDistance * 0.011, 0.065, 2.0);
}

/* ---------- touchdown smoke: regolith cloud kicked up when the lander touches the Moon ---------- */
/** Progress at which the lander is considered on the surface. */
const TOUCHDOWN_PROGRESS = 0.998;
const SMOKE_COUNT = 320;
/** Longest particle (max delay + max lifetime), s. */
const SMOKE_DURATION_S = 5.0;

const smokeVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 aDir;    // launch direction in lander-local space (+Y = local vertical)
attribute vec4 aParams; // x: travel distance, y: delay (s), z: base size, w: lifetime (s)
uniform float uTime;
uniform float uPxScale;
varying float vAlpha;
varying float vShade;
void main() {
  float t = uTime - aParams.y;
  float u = clamp(t / aParams.w, 0.0, 1.0);
  // Thrown out fast, then slowing (ease-out), while the puff drifts up and swells.
  float travel = aParams.x * (1.0 - pow(1.0 - u, 3.0));
  vec3 p = aDir * travel + vec3(0.0, 0.05 + 0.35 * u * u, 0.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float sizeLocal = aParams.z * (0.45 + 2.4 * u);
  gl_PointSize = clamp(sizeLocal * uPxScale / max(-mv.z, 1e-4), 0.0, 640.0);
  float born = step(0.0, t);
  vAlpha = born * smoothstep(0.0, 0.06, u) * (1.0 - smoothstep(0.3, 1.0, u)) * 0.6;
  vShade = fract(sin(dot(aDir.xz, vec2(12.9898, 78.233))) * 43758.5453);
  #include <logdepthbuf_vertex>
}
`;

const smokeFragment = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying float vAlpha;
varying float vShade;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  if (d > 1.0) discard;
  float soft = 1.0 - smoothstep(0.15, 1.0, d);
  vec3 col = mix(vec3(0.52, 0.51, 0.49), vec3(0.78, 0.77, 0.74), vShade);
  gl_FragColor = vec4(col, soft * soft * vAlpha);
  #include <logdepthbuf_fragment>
}
`;

interface LandingSmokeProps {
  position: Vec3;
  heading: Vec3;
  progress: number;
}

/**
 * Grey dust/smoke cloud that bursts out around the footpads at touchdown and clears in a few
 * seconds. Fires each time the flight reaches the surface (progress crossing TOUCHDOWN_PROGRESS).
 */
function LandingSmoke({ position, heading, progress }: LandingSmokeProps) {
  const groupRef = useRef<THREE.Group>(null);
  const startRef = useRef<number | null>(null);
  const pendingRef = useRef(false);
  const prevProgressRef = useRef(progress);

  useEffect(() => {
    const prev = prevProgressRef.current;
    if (progress >= TOUCHDOWN_PROGRESS && prev < TOUCHDOWN_PROGRESS) {
      pendingRef.current = true; // start on the next frame, on the render clock
    } else if (progress < TOUCHDOWN_PROGRESS - 0.01) {
      pendingRef.current = false;
      startRef.current = null;
    }
    prevProgressRef.current = progress;
  }, [progress]);

  const quaternion = useMemo(() => {
    const dir = new THREE.Vector3(...heading);
    if (dir.lengthSq() < 1e-8) dir.set(0, 1, 0);
    else dir.normalize();
    return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  }, [heading]);

  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(SMOKE_COUNT * 3);
    const dirs = new Float32Array(SMOKE_COUNT * 3);
    const params = new Float32Array(SMOKE_COUNT * 4);
    for (let i = 0; i < SMOKE_COUNT; i++) {
      const a = Math.random() * Math.PI * 2;
      const ring = i < SMOKE_COUNT * 0.72;
      // Ring: skims outward along the ground. Column: billows up under the engines.
      const horiz = ring ? 1 : 0.25 + Math.random() * 0.35;
      const up = ring ? 0.04 + Math.random() * 0.22 : 0.7 + Math.random() * 0.5;
      const v = new THREE.Vector3(Math.cos(a) * horiz, up, Math.sin(a) * horiz).normalize();
      dirs.set([v.x, v.y, v.z], i * 3);
      params.set(
        [
          ring ? 1.0 + Math.random() * 2.2 : 0.4 + Math.random() * 0.9, // travel
          Math.random() * (ring ? 0.35 : 0.8), // delay
          ring ? 0.22 + Math.random() * 0.4 : 0.35 + Math.random() * 0.45, // size
          2.4 + Math.random() * 1.8, // lifetime
        ],
        i * 4,
      );
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aDir", new THREE.BufferAttribute(dirs, 3));
    g.setAttribute("aParams", new THREE.BufferAttribute(params, 4));
    return g;
  }, []);

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: smokeVertex,
        fragmentShader: smokeFragment,
        uniforms: { uTime: { value: 0 }, uPxScale: { value: 1 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
      }),
    [],
  );

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  useFrame(({ clock, camera, size, gl }) => {
    const g = groupRef.current;
    if (!g) return;
    if (pendingRef.current) {
      startRef.current = clock.elapsedTime;
      pendingRef.current = false;
    }
    const start = startRef.current;
    const elapsed = start === null ? Infinity : clock.elapsedTime - start;
    g.visible = elapsed < SMOKE_DURATION_S;
    if (!g.visible) return;
    const scale = rocketDisplayScale(camera.position.distanceTo(g.position));
    g.scale.setScalar(scale);
    material.uniforms.uTime.value = elapsed;
    material.uniforms.uPxScale.value =
      size.height * gl.getPixelRatio() * 0.5 * camera.projectionMatrix.elements[5] * scale;
  });

  return (
    <group ref={groupRef} position={position} quaternion={quaternion} visible={false}>
      <points geometry={geometry} material={material} frustumCulled={false} renderOrder={5} />
    </group>
  );
}

interface RocketMarkerProps {
  position: Vec3;
  heading: Vec3;
  isFlying: boolean;
  progress?: number;
}

/** Detailed multi-stage lunar launch/lander spacecraft model with deployable legs and animated retro-plume. */
function RocketMarker({ position, heading, isFlying, progress = 0 }: RocketMarkerProps) {
  const groupRef = useRef<THREE.Group>(null);
  const plumeRef = useRef<THREE.Group>(null);
  const { camera } = useThree();

  const quaternion = useMemo(() => {
    const dir = new THREE.Vector3(...heading);
    if (dir.lengthSq() < 1e-8) dir.set(0, 1, 0);
    else dir.normalize();
    return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  }, [heading]);

  const clampedP = THREE.MathUtils.clamp(progress, 0, 1);
  const legDeploy = smootherstep((clampedP - 0.8) / 0.1);

  let plumeThrottle = 0;
  if (isFlying && clampedP > 0.001 && clampedP < 0.996) {
    if (clampedP <= 0.024) plumeThrottle = 1.05;
    else if (clampedP <= 0.082) plumeThrottle = 0.12;
    else if (clampedP <= 0.106) plumeThrottle = 1.05;
    else if (clampedP <= 0.705) plumeThrottle = 0.08;
    else if (clampedP <= 0.742) plumeThrottle = 0.85;
    else if (clampedP <= 0.86) plumeThrottle = 0.1;
    else if (clampedP < 0.95) plumeThrottle = 0.8;
    else plumeThrottle = THREE.MathUtils.lerp(0.75, 0.24, (clampedP - 0.95) / 0.046);
  }

  useFrame(({ clock }) => {
    const g = groupRef.current;
    if (g) {
      g.scale.setScalar(rocketDisplayScale(camera.position.distanceTo(g.position)));
    }
    if (plumeRef.current) {
      plumeRef.current.visible = plumeThrottle > 0.02;
      if (plumeRef.current.visible) {
        const pulse = plumeThrottle * (0.9 + 0.18 * Math.sin(clock.elapsedTime * 28));
        plumeRef.current.scale.set(0.65 + 0.38 * plumeThrottle, pulse, 0.65 + 0.38 * plumeThrottle);
      }
    }
  });

  const radialAngles = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
  const legAngles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
  const outerNozzles: [number, number][] = [
    [0.2, 0.2],
    [-0.2, 0.2],
    [0.2, -0.2],
    [-0.2, -0.2],
  ];

  // Leg kinematics (hinge at aft skirt -> radially extending strut + brace + footpad)
  const hipX = 0.43;
  const hipY = -0.96;
  const braceX = 0.44;
  const braceY = -1.24;
  const footX = THREE.MathUtils.lerp(0.47, 0.78, legDeploy);
  const footY = THREE.MathUtils.lerp(-1.38, -1.48, legDeploy);

  const mainDx = footX - hipX;
  const mainDy = footY - hipY;
  const mainLen = Math.hypot(mainDx, mainDy);
  const mainRotZ = Math.atan2(mainDx, -mainDy);

  const braceTargetX = footX - 0.08 * legDeploy;
  const braceTargetY = footY + 0.05;
  const braceDx = braceTargetX - braceX;
  const braceDy = braceTargetY - braceY;
  const braceLen = Math.hypot(braceDx, braceDy);
  const braceRotZ = Math.atan2(braceDx, -braceDy);

  return (
    <group ref={groupRef} position={position} quaternion={quaternion}>
      {/* Shift geometry up by 1.48 so local y=0 aligns with the engine bells / footpads */}
      <group position={[0, 1.48, 0]}>
        {/* 1. Aerodynamic nose cap & upper ogive fairing */}
        <mesh position={[0, 1.98, 0]}>
          <sphereGeometry args={[0.08, 16, 12]} />
          <meshStandardMaterial color="#f8fafc" metalness={0.35} roughness={0.28} />
        </mesh>
        <mesh position={[0, 1.72, 0]}>
          <cylinderGeometry args={[0.08, 0.27, 0.52, 24]} />
          <meshStandardMaterial color="#f8fafc" metalness={0.25} roughness={0.35} />
        </mesh>
        {/* Forward optical / docking collar */}
        <mesh position={[0, 1.42, 0]}>
          <cylinderGeometry args={[0.275, 0.295, 0.1, 24]} />
          <meshStandardMaterial color="#0f172a" metalness={0.6} roughness={0.25} />
        </mesh>
        {/* Crew / payload upper stage hull */}
        <mesh position={[0, 1.04, 0]}>
          <cylinderGeometry args={[0.29, 0.35, 0.66, 24]} />
          <meshStandardMaterial color="#f1f5f9" metalness={0.3} roughness={0.35} />
        </mesh>

        {/* 2. Gold Kapton MLI thermal collar & carbon interstage */}
        <mesh position={[0, 0.65, 0]}>
          <cylinderGeometry args={[0.356, 0.356, 0.14, 24]} />
          <meshStandardMaterial color="#d97706" metalness={0.78} roughness={0.22} />
        </mesh>
        <mesh position={[0, 0.44, 0]}>
          <cylinderGeometry args={[0.35, 0.42, 0.28, 24]} />
          <meshStandardMaterial color="#1e293b" metalness={0.45} roughness={0.45} />
        </mesh>
        {radialAngles.map((a) => (
          <mesh
            key={`rcs-${a}`}
            position={[Math.cos(a) * 0.4, 0.52, Math.sin(a) * 0.4]}
            rotation={[0, -a, 0]}
          >
            <boxGeometry args={[0.07, 0.12, 0.07]} />
            <meshStandardMaterial color="#475569" metalness={0.65} roughness={0.3} />
          </mesh>
        ))}

        {/* 3. Cryogenic main core stage + structural rings + LOX/CH4 feedlines */}
        <mesh position={[0, -0.35, 0]}>
          <cylinderGeometry args={[0.42, 0.42, 1.32, 24]} />
          <meshStandardMaterial color="#e2e8f0" metalness={0.35} roughness={0.32} />
        </mesh>
        <mesh position={[0, 0.0, 0]}>
          <cylinderGeometry args={[0.432, 0.432, 0.08, 24]} />
          <meshStandardMaterial color="#1e293b" metalness={0.5} roughness={0.4} />
        </mesh>
        <mesh position={[0, -0.7, 0]}>
          <cylinderGeometry args={[0.432, 0.432, 0.08, 24]} />
          <meshStandardMaterial color="#1e293b" metalness={0.5} roughness={0.4} />
        </mesh>
        {[-0.43, 0.43].map((xOff) => (
          <mesh key={`line-${xOff}`} position={[xOff, -0.35, 0]}>
            <cylinderGeometry args={[0.032, 0.032, 1.24, 10]} />
            <meshStandardMaterial color="#94a3b8" metalness={0.7} roughness={0.28} />
          </mesh>
        ))}
        <mesh position={[0, -1.14, 0]}>
          <cylinderGeometry args={[0.42, 0.45, 0.28, 24]} />
          <meshStandardMaterial color="#334155" metalness={0.65} roughness={0.3} />
        </mesh>

        {/* 4. 4 swept aft stabilizer strakes */}
        {radialAngles.map((a) => (
          <mesh
            key={`fin-${a}`}
            position={[Math.cos(a) * 0.49, -1.0, Math.sin(a) * 0.49]}
            rotation={[0, -a, 0]}
          >
            <boxGeometry args={[0.18, 0.44, 0.04]} />
            <meshStandardMaterial color="#334155" metalness={0.6} roughness={0.35} />
          </mesh>
        ))}

        {/* 5. 4 deployable lunar landing legs + shock struts + circular footpads */}
        {legAngles.map((a) => (
          <group key={`leg-${a}`} rotation={[0, a, 0]}>
            <mesh
              position={[(hipX + footX) * 0.5, (hipY + footY) * 0.5, 0]}
              rotation={[0, 0, mainRotZ]}
            >
              <cylinderGeometry args={[0.034, 0.028, mainLen, 10]} />
              <meshStandardMaterial color="#cbd5e1" metalness={0.75} roughness={0.28} />
            </mesh>
            <mesh
              position={[(braceX + braceTargetX) * 0.5, (braceY + braceTargetY) * 0.5, 0]}
              rotation={[0, 0, braceRotZ]}
            >
              <cylinderGeometry args={[0.022, 0.022, braceLen, 8]} />
              <meshStandardMaterial color="#94a3b8" metalness={0.7} roughness={0.32} />
            </mesh>
            <mesh position={[footX, footY, 0]}>
              <cylinderGeometry args={[0.09, 0.125, 0.04, 16]} />
              <meshStandardMaterial color="#d97706" metalness={0.8} roughness={0.25} />
            </mesh>
          </group>
        ))}

        {/* 6. 5-nozzle Inconel parabolic engine cluster + combustion glow */}
        <mesh position={[0, -1.39, 0]}>
          <cylinderGeometry args={[0.09, 0.17, 0.24, 16]} />
          <meshStandardMaterial color="#1f2937" metalness={0.85} roughness={0.22} />
        </mesh>
        {outerNozzles.map(([nx, nz], idx) => (
          <mesh key={`bell-${idx}`} position={[nx, -1.36, nz]}>
            <cylinderGeometry args={[0.06, 0.115, 0.2, 14]} />
            <meshStandardMaterial color="#1f2937" metalness={0.85} roughness={0.22} />
          </mesh>
        ))}
        <mesh position={[0, -1.48, 0]}>
          <cylinderGeometry args={[0.12, 0.24, 0.05, 16]} />
          <meshBasicMaterial color={plumeThrottle > 0.02 ? "#fb923c" : "#334155"} toneMapped={false} />
        </mesh>

        {/* 7. Multi-layer supersonic Mach exhaust plume (pointing aft -Y) */}
        <group ref={plumeRef} position={[0, -1.5, 0]} visible={plumeThrottle > 0.02}>
          <mesh position={[0, -0.45, 0]} rotation={[Math.PI, 0, 0]}>
            <coneGeometry args={[0.16, 0.9, 16]} />
            <meshBasicMaterial
              color="#fef08a"
              transparent
              opacity={0.95}
              blending={THREE.AdditiveBlending}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
          <mesh position={[0, -0.82, 0]} rotation={[Math.PI, 0, 0]}>
            <coneGeometry args={[0.28, 1.64, 18]} />
            <meshBasicMaterial
              color="#fbbf24"
              transparent
              opacity={0.65}
              blending={THREE.AdditiveBlending}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
          <mesh position={[0, -1.05, 0]} rotation={[Math.PI, 0, 0]}>
            <coneGeometry args={[0.38, 2.1, 18]} />
            <meshBasicMaterial
              color="#f97316"
              transparent
              opacity={0.34}
              blending={THREE.AdditiveBlending}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
        </group>
      </group>
    </group>
  );
}

const spaceMoonFragment = moonFragment
  .replace(
    "uniform float uExposure;",
    "uniform float uExposure;\nuniform float uAmbient;\nuniform float uOpacity;",
  )
  .replace(
    "vec3 col = albedo * (sunCol * refl * shadow + eshine);",
    "vec3 col = albedo * (sunCol * refl * shadow + eshine + vec3(0.92, 0.95, 1.0) * uAmbient);",
  )
  .replace(
    "gl_FragColor = vec4(col * uExposure, 1.0);",
    "gl_FragColor = vec4(col * uExposure, uOpacity);",
  );

interface RealisticBodiesProps {
  movingMoonPos: Vec3;
  moonQuaternion: THREE.Quaternion;
  arrivalMoonPos: Vec3 | null;
  arrivalQuaternion: THREE.Quaternion;
  arrivalFade: number;
  arrivalSitePos: Vec3 | null;
  sunDirRaw: Vec3;
  earthSpinY: number;
  earthEpochUtc: string;
  launchPadPos: Vec3;
  showGrid: boolean;
  layerTex: THREE.CanvasTexture | null;
  sites: Site[];
  selectedSiteId?: string | null;
  onSelectSite?: (id: string) => void;
  selectedPoint?: LatLon | null;
  onSelectPoint?: (p: LatLon) => void;
  onStandOnPoint?: (p: LatLon) => void;
  /** Sites being compared: a coloured ring on the Moon in each one's dock colour. */
  compareMarkers?: readonly { latDeg: number; lonDeg: number; color: string }[];
  /** Best-site highlights of the active layer, drawn as small green dots on the surface. */
  highlightMarkers?: readonly LatLon[];
}

/** Inverse of moonFixedToGroup + latLonToMoonFixed: a point in the Moon group's local space -> lat/lon. */
function groupToLatLon(v: THREE.Vector3): LatLon {
  const x = v.x;
  const y = -v.z;
  const z = v.y;
  const r = Math.hypot(x, y, z) || 1;
  return { latDeg: (Math.asin(z / r) * 180) / Math.PI, lonDeg: (Math.atan2(y, x) * 180) / Math.PI };
}

/** Ignore clicks that were really drags of the camera (pixels moved between press and release). */
const CLICK_MAX_DRAG_PX = 5;

const J2000_UTC_MS = Date.UTC(2000, 0, 1, 12, 0, 0);

// Module-level LROC/LOLA texture cache so React StrictMode remounts never drop or re-fetch maps
let cachedMoonColorTex: THREE.Texture | null = null;
let cachedMoonColorWidth = 8192;
let cachedMoonSlopeTex: THREE.Texture | null = null;
let cachedMoonSlopeScale = 0.8;
let moonColorLoadTier: "none" | "4k" | "8k" = "none";
let moonSlopeLoadStarted = false;
const moonTextureListeners = new Set<() => void>();

function notifyMoonTextureListeners() {
  moonTextureListeners.forEach((cb) => cb());
}

function configureMoonTexture(tex: THREE.Texture, srgb: boolean, anisotropy: number) {
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
}

function ensureMoonTextures(maxTextureSize: number, maxAnisotropy: number) {
  if (typeof window === "undefined") return;
  const loader = new THREE.TextureLoader();
  const anisotropy = Math.min(8, Math.max(1, maxAnisotropy || 8));

  // Load 4K LROC albedo first for near-instant visual fidelity
  if (moonColorLoadTier === "none") {
    moonColorLoadTier = "4k";
    const urls4k = moonTextureUrls("/moon", 4096, anisotropy);
    if (urls4k.color) {
      loader.load(
        urls4k.color,
        (tex) => {
          configureMoonTexture(tex, true, urls4k.anisotropy ?? anisotropy);
          if (!cachedMoonColorTex || cachedMoonColorWidth < 8192) {
            cachedMoonColorTex = tex;
            cachedMoonColorWidth = (tex.image as { width?: number } | undefined)?.width ?? 4096;
            notifyMoonTextureListeners();
          } else {
            tex.dispose();
          }
        },
        undefined,
        () => {
          // Keep analytical shader albedo fallback if static texture fails to load
        },
      );
    }
  }

  // Upgrade seamlessly to 8K LROC albedo when supported by the GPU
  if (maxTextureSize >= 8192 && moonColorLoadTier !== "8k") {
    moonColorLoadTier = "8k";
    const urls8k = moonTextureUrls("/moon", maxTextureSize, anisotropy);
    if (urls8k.color) {
      loader.load(
        urls8k.color,
        (tex) => {
          configureMoonTexture(tex, true, urls8k.anisotropy ?? anisotropy);
          const prev = cachedMoonColorTex;
          cachedMoonColorTex = tex;
          cachedMoonColorWidth = (tex.image as { width?: number } | undefined)?.width ?? 8192;
          notifyMoonTextureListeners();
          if (prev && prev !== tex) prev.dispose();
        },
        undefined,
        () => {
          // Retain 4K LROC map if 8K fetch fails
        },
      );
    }
  }

  // Load 4K LOLA slope relief gradient map once
  if (!moonSlopeLoadStarted) {
    moonSlopeLoadStarted = true;
    const urlsSlope = moonTextureUrls("/moon", maxTextureSize, anisotropy);
    if (urlsSlope.slope) {
      loader.load(
        urlsSlope.slope,
        (tex) => {
          configureMoonTexture(tex, false, urlsSlope.anisotropy ?? anisotropy);
          cachedMoonSlopeTex = tex;
          cachedMoonSlopeScale = urlsSlope.slopeScale ?? 0.8;
          notifyMoonTextureListeners();
        },
        undefined,
        () => {
          // Keep analytical micro-crater shading fallback if LOLA slope map is missing
        },
      );
    }
  }
}

function applyCachedMoonTextures(mu: Record<string, THREE.IUniform>) {
  if (cachedMoonColorTex && mu.uColorMap.value !== cachedMoonColorTex) {
    mu.uColorMap.value = cachedMoonColorTex;
    mu.uHasColor.value = 1;
    mu.uTexel.value = (2 * Math.PI) / Math.max(1, cachedMoonColorWidth);
  }
  if (cachedMoonSlopeTex && mu.uSlopeMap.value !== cachedMoonSlopeTex) {
    mu.uSlopeMap.value = cachedMoonSlopeTex;
    mu.uHasSlope.value = 1;
    mu.uSlopeScale.value = cachedMoonSlopeScale;
  }
}

/**
 * Physically based GLSL Moon (LROC albedo + LOLA slope relief + Earthshine + lunar/solar eclipses),
 * translucent arrival Moon using the same LROC/LOLA Moon shader, and Earth + Rayleigh/Mie atmosphere.
 */
function RealisticBodies({
  movingMoonPos,
  moonQuaternion,
  arrivalMoonPos,
  arrivalQuaternion,
  arrivalFade,
  arrivalSitePos,
  sunDirRaw,
  earthSpinY,
  earthEpochUtc,
  launchPadPos,
  showGrid,
  layerTex,
  sites,
  selectedSiteId,
  onSelectSite,
  selectedPoint,
  onSelectPoint,
  onStandOnPoint,
  compareMarkers,
  highlightMarkers,
}: RealisticBodiesProps) {
  const { gl } = useThree();
  const [hoveredSiteId, setHoveredSiteId] = useState<string | null>(null);

  const createMoonUniforms = () => ({
    uSunObj: { value: new THREE.Vector3(1, 0, 0) },
    uSunDist: { value: 149_597 },
    uSunRadius: { value: SUN_RADIUS_KM * k },
    uEarthObj: { value: new THREE.Vector3(-384, 0, 0) },
    uEarthShadowRadius: { value: EARTH_SHADOW_RADIUS_KM * k },
    uCamObj: { value: new THREE.Vector3(0, 0, 10) },
    uEarthIllum: { value: 0.5 },
    uEarthshine: { value: 0.0 },
    uEclipses: { value: 1 },
    uGrid: { value: showGrid ? 1 : 0 },
    uExposure: { value: 0.76 },
    uAmbient: { value: 0.0 },
    uOpacity: { value: 1.0 },
    uColorMap: { value: null as THREE.Texture | null },
    uHasColor: { value: 0 },
    uSlopeMap: { value: null as THREE.Texture | null },
    uHasSlope: { value: 0 },
    uSlopeScale: { value: 0.8 },
    uRelief: { value: 1.5 },
    uTexel: { value: (2 * Math.PI) / 8192 },
  });

  const moonUniforms = useMemo(createMoonUniforms, []);
  const arrivalMoonUniforms = useMemo(
    () => ({
      ...createMoonUniforms(),
      uExposure: { value: 0.96 },
      uAmbient: { value: 0.24 },
      uOpacity: { value: 0.52 },
    }),
    [],
  );

  const earthUniforms = useMemo(
    () => ({
      uSunObj: { value: new THREE.Vector3(1, 0, 0) },
      uSunDist: { value: 149_597 },
      uSunRadius: { value: SUN_RADIUS_KM * k },
      uMoonObj: { value: new THREE.Vector3(384, 0, 0) },
      uMoonRadius: { value: MOON_R },
      uCamObj: { value: new THREE.Vector3(0, 0, 20) },
      uTime: { value: 9920 },
      uEclipses: { value: 1 },
      uExposure: { value: 0.95 },
    }),
    [],
  );

  const atmoUniforms = useMemo(
    () => ({
      uSunObj: { value: new THREE.Vector3(1, 0, 0) },
      uCamObj: { value: new THREE.Vector3(0, 0, 20) },
      uExposure: { value: 0.95 },
    }),
    [],
  );

  // Build imperative ShaderMaterials so R3F never shallow-clones uniforms away from live updates
  const moonMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: moonUniforms,
        vertexShader: moonVertex,
        fragmentShader: spaceMoonFragment,
      }),
    [moonUniforms],
  );

  const arrivalMoonMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: arrivalMoonUniforms,
        vertexShader: moonVertex,
        fragmentShader: spaceMoonFragment,
        transparent: true,
        depthWrite: false,
      }),
    [arrivalMoonUniforms],
  );

  const earthMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: earthUniforms,
        vertexShader: earthVertex,
        fragmentShader: earthFragment,
      }),
    [earthUniforms],
  );

  const atmoMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: atmoUniforms,
        vertexShader: earthVertex,
        fragmentShader: atmosphereFragment,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      }),
    [atmoUniforms],
  );

  useEffect(() => {
    const syncTextures = () => {
      applyCachedMoonTextures(moonMaterial.uniforms);
      applyCachedMoonTextures(arrivalMoonMaterial.uniforms);
    };

    moonTextureListeners.add(syncTextures);
    syncTextures();
    ensureMoonTextures(gl.capabilities.maxTextureSize, gl.capabilities.getMaxAnisotropy());

    return () => {
      moonTextureListeners.delete(syncTextures);
      moonMaterial.dispose();
      arrivalMoonMaterial.dispose();
      earthMaterial.dispose();
      atmoMaterial.dispose();
    };
  }, [gl, moonMaterial, arrivalMoonMaterial, earthMaterial, atmoMaterial]);

  const scratch = useMemo(
    () => ({
      vSun: new THREE.Vector3(),
      vMoon: new THREE.Vector3(),
      vArrMoon: new THREE.Vector3(),
      vSunFromMoon: new THREE.Vector3(),
      vSunFromArrMoon: new THREE.Vector3(),
      vSunHat: new THREE.Vector3(),
      vMoonHat: new THREE.Vector3(),
      vArrMoonHat: new THREE.Vector3(),
      qInvMoon: new THREE.Quaternion(),
      qInvArrMoon: new THREE.Quaternion(),
      qInvEarth: new THREE.Quaternion(),
      eEarth: new THREE.Euler(),
    }),
    [],
  );

  useFrame(({ camera }) => {
    const {
      vSun,
      vMoon,
      vArrMoon,
      vSunFromMoon,
      vSunFromArrMoon,
      vSunHat,
      vMoonHat,
      vArrMoonHat,
      qInvMoon,
      qInvArrMoon,
      qInvEarth,
      eEarth,
    } = scratch;

    vSun.set(sunDirRaw[0], sunDirRaw[1], sunDirRaw[2]);
    vMoon.set(movingMoonPos[0], movingMoonPos[1], movingMoonPos[2]);
    qInvMoon.copy(moonQuaternion).invert();
    eEarth.set(0, earthSpinY, 0);
    qInvEarth.setFromEuler(eEarth).invert();

    if (vSun.lengthSq() > 1e-8) vSunHat.copy(vSun).normalize();
    else vSunHat.set(1, 0, 0);

    if (vMoon.lengthSq() > 1e-8) vMoonHat.copy(vMoon).normalize();
    else vMoonHat.set(1, 0, 0);

    // Sync cached LROC & LOLA textures directly onto live Moon ShaderMaterial uniforms
    const mu = moonMaterial.uniforms;
    applyCachedMoonTextures(mu);

    // Moon object-space uniforms (photometry, LOLA slopes, Earthshine & eclipse geometry)
    vSunFromMoon.copy(vSun).sub(vMoon);
    mu.uSunDist.value = Math.max(1e-3, vSunFromMoon.length());
    mu.uSunObj.value.copy(vSunFromMoon).normalize().applyQuaternion(qInvMoon);
    mu.uEarthObj.value.copy(vMoon).negate().applyQuaternion(qInvMoon);
    mu.uCamObj.value.copy(camera.position).sub(vMoon).applyQuaternion(qInvMoon);
    mu.uEarthIllum.value = 0.5 * (1 + THREE.MathUtils.clamp(vSunHat.dot(vMoonHat), -1, 1));
    mu.uGrid.value = showGrid ? 1 : 0;
    mu.uExposure.value = 0.85;
    mu.uAmbient.value = 0.0;
    mu.uOpacity.value = 1.0;

    // Translucent arrival Moon using the same LROC/LOLA Moon shader
    if (arrivalMoonPos && arrivalFade > 0.01) {
      vArrMoon.set(arrivalMoonPos[0], arrivalMoonPos[1], arrivalMoonPos[2]);
      if (vArrMoon.lengthSq() > 1e-8) vArrMoonHat.copy(vArrMoon).normalize();
      else vArrMoonHat.set(1, 0, 0);

      qInvArrMoon.copy(arrivalQuaternion).invert();
      vSunFromArrMoon.copy(vSun).sub(vArrMoon);
      const amu = arrivalMoonMaterial.uniforms;
      applyCachedMoonTextures(amu);
      amu.uSunDist.value = Math.max(1e-3, vSunFromArrMoon.length());
      amu.uSunObj.value.copy(vSunFromArrMoon).normalize().applyQuaternion(qInvArrMoon);
      amu.uEarthObj.value.copy(vArrMoon).negate().applyQuaternion(qInvArrMoon);
      amu.uCamObj.value.copy(camera.position).sub(vArrMoon).applyQuaternion(qInvArrMoon);
      amu.uEarthIllum.value = 0.5 * (1 + THREE.MathUtils.clamp(vSunHat.dot(vArrMoonHat), -1, 1));
      amu.uGrid.value = showGrid ? 1 : 0;
      amu.uExposure.value = 0.95;
      amu.uAmbient.value = 0.22;
      amu.uOpacity.value = 0.52 * arrivalFade;
    }

    // Earth + Atmosphere object-space uniforms
    const eu = earthMaterial.uniforms;
    eu.uSunDist.value = Math.max(1e-3, vSun.length());
    eu.uSunObj.value.copy(vSunHat).applyQuaternion(qInvEarth);
    eu.uMoonObj.value.copy(vMoon).applyQuaternion(qInvEarth);
    eu.uCamObj.value.copy(camera.position).applyQuaternion(qInvEarth);
    const epochMs = Date.parse(earthEpochUtc);
    eu.uTime.value = (Number.isFinite(epochMs) ? epochMs - J2000_UTC_MS : 0) / 86_400_000;

    const au = atmoMaterial.uniforms;
    au.uSunObj.value.copy(eu.uSunObj.value);
    au.uCamObj.value.copy(eu.uCamObj.value);
  });

  return (
    <>
      {/* Earth at Origin + Rayleigh/Mie Atmosphere + Fixed Launch Site (KSC LC-39A) */}
      <group>
        <mesh rotation={[0, earthSpinY, 0]}>
          <sphereGeometry args={[EARTH_R, 128, 64]} />
          <primitive object={earthMaterial} attach="material" />
        </mesh>
        <mesh rotation={[0, earthSpinY, 0]}>
          <sphereGeometry args={[EARTH_R * 1.035, 96, 48]} />
          <primitive object={atmoMaterial} attach="material" />
        </mesh>
        {/* Fixed launch site marker anchored to exact ECI surface pad */}
        <mesh position={launchPadPos}>
          <sphereGeometry args={[0.24, 16, 16]} />
          <meshBasicMaterial color="#fbbf24" toneMapped={false} />
        </mesh>
        <mesh position={launchPadPos}>
          <sphereGeometry args={[0.52, 16, 16]} />
          <meshBasicMaterial color="#fbbf24" transparent opacity={0.34} depthWrite={false} toneMapped={false} />
        </mesh>
      </group>

      {/* Current Opaque Moon (LROC 8K/4K + LOLA 4K relief + optional telemetry overlay & site pins) */}
      <group position={movingMoonPos} quaternion={moonQuaternion}>
        <mesh
          onPointerMove={() => {
            if (hoveredSiteId !== null) setHoveredSiteId(null);
          }}
          onClick={(e: ThreeEvent<MouseEvent>) => {
            if (!onSelectPoint || e.delta > CLICK_MAX_DRAG_PX || !e.object.parent) return;
            e.stopPropagation();
            onSelectPoint(groupToLatLon(e.object.parent.worldToLocal(e.point.clone())));
          }}
          onDoubleClick={(e: ThreeEvent<MouseEvent>) => {
            if (!onStandOnPoint || !e.object.parent) return;
            e.stopPropagation();
            onStandOnPoint(groupToLatLon(e.object.parent.worldToLocal(e.point.clone())));
          }}
        >
          <sphereGeometry args={[MOON_R, 256, 128]} />
          <primitive object={moonMaterial} attach="material" />
        </mesh>
        {layerTex && (
          <mesh>
            <sphereGeometry args={[MOON_R * 1.003, 96, 64]} />
            <meshBasicMaterial
              map={layerTex}
              transparent
              opacity={0.62}
              depthWrite={false}
              toneMapped={false}
            />
          </mesh>
        )}
        {sites.map((s) => {
          const isSelected = s.id === selectedSiteId;
          const isHovered = s.id === hoveredSiteId;
          const pos = moonFixedToGroup(latLonToMoonFixed(s.latDeg, s.lonDeg, isSelected ? 0 : 8000));
          return (
            <group key={s.id} position={pos}>
              <mesh>
                <sphereGeometry args={[isSelected ? 0.034 : isHovered ? 0.026 : 0.018, 14, 14]} />
                <meshBasicMaterial color={isSelected ? "#ffffff" : isHovered ? "#fef08a" : "#fbbf24"} toneMapped={false} />
              </mesh>
              {/* invisible, larger hit target so the small dot stays easy to hover and click */}
              <mesh
                onClick={(e: ThreeEvent<MouseEvent>) => {
                  e.stopPropagation();
                  onSelectSite?.(s.id);
                }}
                onPointerOver={(e: ThreeEvent<PointerEvent>) => {
                  e.stopPropagation();
                  setHoveredSiteId(s.id);
                }}
                onPointerOut={(e: ThreeEvent<PointerEvent>) => {
                  e.stopPropagation();
                  setHoveredSiteId((cur) => (cur === s.id ? null : cur));
                }}
              >
                <sphereGeometry args={[0.11, 12, 12]} />
                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
              </mesh>
              {isSelected && (
                <mesh>
                  <sphereGeometry args={[0.068, 16, 16]} />
                  <meshBasicMaterial color="#fbbf24" transparent opacity={0.38} depthWrite={false} toneMapped={false} />
                </mesh>
              )}
              {isHovered && (
                <Html position={[0, 0.06, 0]} pointerEvents="none">
                  <div
                    style={{
                      pointerEvents: "none",
                      userSelect: "none",
                      transform: "translate(-50%, calc(-100% - 8px))",
                      background: "rgba(6, 8, 14, 0.92)",
                      border: "1px solid rgba(251, 191, 36, 0.25)",
                      borderTop: "2px solid #fbbf24",
                      borderRadius: "4px",
                      padding: "5px 9px",
                      boxShadow: "0 6px 18px rgba(0, 0, 0, 0.65)",
                      backdropFilter: "blur(8px)",
                      WebkitBackdropFilter: "blur(8px)",
                      whiteSpace: "nowrap",
                      textAlign: "center",
                    }}
                  >
                    <div style={{ fontWeight: 600, color: "#f8fafc", fontSize: "11px", letterSpacing: "0.02em", lineHeight: 1.25 }}>
                      {s.name}
                    </div>
                    <div style={{ fontFamily: "monospace", fontSize: "10px", color: "#94a3b8", marginTop: "2px", lineHeight: 1.2 }}>
                      {`${Math.abs(s.latDeg).toFixed(3)}° ${s.latDeg >= 0 ? "N" : "S"} · ${Math.abs(s.lonDeg).toFixed(3)}° ${s.lonDeg >= 0 ? "E" : "W"}`}
                    </div>
                  </div>
                </Html>
              )}
            </group>
          );
        })}
        {(highlightMarkers ?? []).map((p) => (
          <group key={`hl-${p.latDeg},${p.lonDeg}`} position={moonFixedToGroup(latLonToMoonFixed(p.latDeg, p.lonDeg, 4000))}>
            <mesh>
              <sphereGeometry args={[0.014, 10, 10]} />
              <meshBasicMaterial color="#2ecc71" toneMapped={false} />
            </mesh>
            <mesh>
              <sphereGeometry args={[0.028, 12, 12]} />
              <meshBasicMaterial color="#2ecc71" transparent opacity={0.3} depthWrite={false} toneMapped={false} />
            </mesh>
          </group>
        ))}
        {(compareMarkers ?? []).map((c) => (
          <group key={`cmp-${c.latDeg},${c.lonDeg}`} position={moonFixedToGroup(latLonToMoonFixed(c.latDeg, c.lonDeg, 4000))}>
            <mesh>
              <sphereGeometry args={[0.03, 14, 14]} />
              <meshBasicMaterial color={c.color} toneMapped={false} />
            </mesh>
            <mesh>
              <sphereGeometry args={[0.06, 16, 16]} />
              <meshBasicMaterial color={c.color} transparent opacity={0.35} depthWrite={false} toneMapped={false} />
            </mesh>
          </group>
        ))}
        {selectedPoint && !sites.some((s) => s.id === selectedSiteId) && (
          <group position={moonFixedToGroup(latLonToMoonFixed(selectedPoint.latDeg, selectedPoint.lonDeg, 0))}>
            <mesh>
              <sphereGeometry args={[0.034, 14, 14]} />
              <meshBasicMaterial color="#ffffff" toneMapped={false} />
            </mesh>
            <mesh>
              <sphereGeometry args={[0.068, 16, 16]} />
              <meshBasicMaterial color="#38bdf8" transparent opacity={0.38} depthWrite={false} toneMapped={false} />
            </mesh>
          </group>
        )}
      </group>

      {/* Translucent Arrival Moon rendered with the same LROC/LOLA Moon shader */}
      {arrivalMoonPos && arrivalFade > 0.01 && (
        <group position={arrivalMoonPos} quaternion={arrivalQuaternion}>
          <mesh renderOrder={3}>
            <sphereGeometry args={[MOON_R, 128, 64]} />
            <primitive object={arrivalMoonMaterial} attach="material" />
          </mesh>
          {arrivalSitePos && (
            <group position={arrivalSitePos}>
              <mesh renderOrder={4}>
                <sphereGeometry args={[0.075, 14, 14]} />
                <meshBasicMaterial color="#fbbf24" transparent opacity={arrivalFade} depthWrite={false} toneMapped={false} />
              </mesh>
              <mesh renderOrder={4}>
                <sphereGeometry args={[0.155, 16, 16]} />
                <meshBasicMaterial color="#fbbf24" transparent opacity={0.34 * arrivalFade} depthWrite={false} toneMapped={false} />
              </mesh>
            </group>
          )}
        </group>
      )}
    </>
  );
}

function interpolateSunPosKm(track: BodiesTrack | null, tMs: number, fallback: Vec3): Vec3 {
  if (!track || track.samples.length === 0) return fallback;
  const { tMs: ts, samples } = track;
  const n = samples.length;
  if (n === 1 || tMs <= ts[0]) return [...samples[0].sunPosKm] as Vec3;
  if (tMs >= ts[n - 1]) return [...samples[n - 1].sunPosKm] as Vec3;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= tMs) lo = mid;
    else hi = mid;
  }
  const u = (tMs - ts[lo]) / Math.max(1, ts[hi] - ts[lo]);
  const p0 = samples[lo].sunPosKm;
  const p1 = samples[hi].sunPosKm;
  return [
    p0[0] + u * (p1[0] - p0[0]),
    p0[1] + u * (p1[1] - p0[1]),
    p0[2] + u * (p1[2] - p0[2]),
  ];
}

export function SpaceScene({
  bodies,
  moonTrack,
  timeIndex = 0,
  currentTimeUtc,
  orbitCenterUtc,
  orbitTrack,
  trajectory,
  trajectoryProgress = 0,
  sites = [],
  selectedSiteId,
  onSelectSite,
  selectedPoint = null,
  onSelectPoint,
  onStandOnPoint,
  focus = "moon",
  launchSite = DEFAULT_LAUNCH_SITE,
  isLaunching = false,
  activeLayer = "none",
  layerImageUrl = null,
  layerHighlights,
  compareMarkers,
  showGrid = false,
  subSolar = null,
  subEarth = null,
}: SpaceSceneProps) {
  // Combine all bodies samples (dense flight moonTrack + mission stay bodies) for interpolation
  const combinedBodies = useMemo<BodiesResponse | null>(() => {
    if (!bodies && !moonTrack && !orbitTrack) return null;
    const sampleMap = new Map<string, BodiesResponse["samples"][number]>();
    for (const src of [orbitTrack, bodies, moonTrack]) {
      for (const smp of src?.samples ?? []) sampleMap.set(smp.utc, smp);
    }
    return { frame: "ECI_J2000", samples: Array.from(sampleMap.values()) };
  }, [bodies, moonTrack, orbitTrack]);

  // The Moon at any instant, interpolated from the API's /bodies samples (DE440) or fast local analytical model
  const track = useMemo(() => bodiesTrack(combinedBodies), [combinedBodies]);
  // The samples come from several requests (hourly over the flight, coarser over the stay, two at the
  // view time), so there can be gaps of days between neighbours. Interpolating across such a gap draws
  // a chord through the orbit instead of the ellipse: only interpolate between samples at most
  // MAX_SAMPLE_GAP_MS apart, and use the analytical model elsewhere.
  const moonAt = useCallback(
    (tMs: number): MoonState | null => {
      if (track) {
        const ts = track.tMs;
        const n = ts.length;
        if (n > 1 && tMs >= ts[0] && tMs <= ts[n - 1]) {
          let lo = 0;
          let hi = n - 1;
          while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (ts[mid] <= tMs) lo = mid;
            else hi = mid;
          }
          if (ts[hi] - ts[lo] <= MAX_SAMPLE_GAP_MS) return moonAtUtcMs(track, tMs);
        }
      }
      return analyticMoonStateAt(tMs);
    },
    [track],
  );
  const samples = bodies?.samples ?? [];
  const safeIndex = samples.length > 0 ? Math.min(Math.max(0, timeIndex), samples.length - 1) : 0;
  const sample = samples[safeIndex];

  const currentMs = useMemo(() => (currentTimeUtc ? Date.parse(currentTimeUtc) : null), [currentTimeUtc]);
  const hasCurrentTime = currentMs !== null && Number.isFinite(currentMs);

  const currentMoonState = useMemo(() => {
    if (!hasCurrentTime) return null;
    return moonAt(currentMs);
  }, [hasCurrentTime, moonAt, currentMs]);

  const baseMoonPos: Vec3 = useMemo(() => {
    if (currentMoonState) return eciToScene(currentMoonState.moonPosKm);
    return sample ? eciToScene(sample.moonPosKm) : [384.4, 0, 0];
  }, [currentMoonState, sample]);

  const sunDirRaw: Vec3 = useMemo(() => {
    if (hasCurrentTime) {
      if (track && track.samples.length > 1 && currentMs >= track.tMs[0] && currentMs <= track.tMs[track.samples.length - 1]) {
        const sunEci = interpolateSunPosKm(track, currentMs, sample?.sunPosKm ?? [149_597_870, 0, 0]);
        return eciToScene(sunEci);
      }
      return eciToScene(analyticMoonStateAt(currentMs).sunPosKm);
    }
    return sample ? eciToScene(sample.sunPosKm) : [149597, 0, 0];
  }, [hasCurrentTime, track, currentMs, sample]);

  // The Sun is drawn at its true ECI position (~150 000 units, inside the 550 000 skybox and the
  // 1e7 far plane), so its size and direction are right from any camera position.
  const sunVisualPos: Vec3 = useMemo(() => {
    const v = new THREE.Vector3(...sunDirRaw);
    if (v.lengthSq() < 1e-6) return [149_597, 0, 0];
    return [v.x, v.y, v.z];
  }, [sunDirRaw]);

  const isDynamicSolver = Boolean(trajectory && trajectory.solver !== "placeholder");

  const depMoonState = useMemo(
    () => (isDynamicSolver && trajectory ? moonAt(Date.parse(trajectory.departureUtc)) : null),
    [isDynamicSolver, trajectory, moonAt],
  );

  const arrMoonState = useMemo(
    () => (isDynamicSolver && trajectory ? moonAt(Date.parse(trajectory.arrivalUtc)) : null),
    [isDynamicSolver, trajectory, moonAt],
  );

  const windowRotQuat = useMemo(() => {
    const q = new THREE.Quaternion();
    if (isDynamicSolver || !trajectory || !sample || !samples[0] || trajectory.departureUtc === sample.utc) {
      return q;
    }
    const v0 = new THREE.Vector3(...eciToScene(samples[0].moonPosKm)).normalize();
    const vTarget = new THREE.Vector3(...baseMoonPos).normalize();
    if (v0.lengthSq() > 0.5 && vTarget.lengthSq() > 0.5) {
      if (v0.dot(vTarget) < -0.999) {
        const p1 = samples[1]
          ? new THREE.Vector3(...eciToScene(samples[1].moonPosKm))
          : new THREE.Vector3(0, 0, -1);
        const axis = new THREE.Vector3().crossVectors(v0, p1);
        if (axis.lengthSq() < 1e-4) axis.set(0, 1, 0);
        q.setFromAxisAngle(axis.normalize(), Math.PI);
      } else {
        q.setFromUnitVectors(v0, vTarget);
      }
    }
    return q;
  }, [isDynamicSolver, trajectory, sample, samples, baseMoonPos]);

  const departureMoonPos: Vec3 = useMemo(
    () => (isDynamicSolver && depMoonState ? eciToScene(depMoonState.moonPosKm) : baseMoonPos),
    [isDynamicSolver, depMoonState, baseMoonPos],
  );

  const departureQuaternion = useMemo(() => {
    if (currentMoonState && (!trajectory || trajectoryProgress <= 0 || trajectoryProgress >= 1)) {
      return moonQuatToScene(currentMoonState.moonQuat);
    }
    if (isDynamicSolver && depMoonState) {
      return moonQuatToScene(depMoonState.moonQuat);
    }
    return sample ? moonQuatToScene(sample.moonQuat) : new THREE.Quaternion();
  }, [currentMoonState, trajectory, trajectoryProgress, isDynamicSolver, depMoonState, sample]);

  const arrivalMoonPos: Vec3 | null = useMemo(() => {
    if (!trajectory) return null;
    // Same ephemeris as the moving Moon, so the descent ends exactly on the Moon drawn at touchdown.
    if (isDynamicSolver && arrMoonState) return eciToScene(arrMoonState.moonPosKm);
    const v = new THREE.Vector3(...eciToScene(trajectory.moonPosAtArrivalKm));
    if (!isDynamicSolver) v.applyQuaternion(windowRotQuat);
    return [v.x, v.y, v.z];
  }, [trajectory, isDynamicSolver, windowRotQuat, arrMoonState]);



  const arrivalQuaternion = useMemo(() => {
    if (isDynamicSolver && arrMoonState) {
      return moonQuatToScene(arrMoonState.moonQuat);
    }
    const arrivalSample = trajectory ? samples.find((s) => s.utc === trajectory.arrivalUtc) : undefined;
    if (arrivalSample) {
      if (sample && trajectory?.departureUtc === sample.utc) {
        return moonQuatToScene(arrivalSample.moonQuat);
      }
      return windowRotQuat.clone().multiply(moonQuatToScene(arrivalSample.moonQuat)).normalize();
    }
    if (sample && trajectory?.departureUtc === sample.utc && safeIndex + 1 < samples.length) {
      return moonQuatToScene(samples[safeIndex + 1].moonQuat);
    }
    if (samples.length >= 2) {
      return windowRotQuat.clone().multiply(moonQuatToScene(samples[1].moonQuat)).normalize();
    }
    return sample ? moonQuatToScene(sample.moonQuat) : new THREE.Quaternion();
  }, [isDynamicSolver, arrMoonState, sample, trajectory, safeIndex, samples, windowRotQuat]);


  // The blue ring is the Moon's real path (ephemeris): one sidereal month centred on orbitCenterUtc
  // (the middle of the mission window), else on the departure. The Moon is always drawn from the same
  // ephemeris (before launch, in flight, during the stay), so it sits on the line throughout.
  const { orbitPoints, orbitNormal } = useMemo(() => {
    const SIDEREAL_MS = 27.321661 * 86_400_000;
    const depMs = trajectory
      ? Date.parse(trajectory.departureUtc)
      : sample
        ? Date.parse(sample.utc)
        : Date.parse("2027-03-01T00:00:00Z");
    const centerMs = orbitCenterUtc ? Date.parse(orbitCenterUtc) : depMs;
    const startMs = (Number.isFinite(centerMs) ? centerMs : depMs) - SIDEREAL_MS / 2;
    const endMs = startMs + SIDEREAL_MS;
    const segs = 280;
    // During the flight the ring is sampled at exactly the trail's instants and is not moved by the
    // loop closing, so the Moon's trail lies on it instead of cutting slightly different chords.
    const arrMs = trajectory ? Date.parse(trajectory.arrivalUtc) : NaN;
    const splice = isDynamicSolver && depMs > startMs && arrMs < endMs && arrMs > depMs;
    const times: number[] = [];
    for (let k = 0; k <= segs; k++) {
      const t = startMs + (k / segs) * SIDEREAL_MS;
      if (splice && t >= depMs && t <= arrMs) continue;
      if (splice && t > arrMs && (times.length === 0 || times[times.length - 1] < depMs)) {
        for (let i = 0; i <= MOON_TRAIL_SEGS; i++) times.push(depMs + (i / MOON_TRAIL_SEGS) * (arrMs - depMs));
      }
      times.push(t);
    }
    const ring: Vec3[] = [];
    let pinFrom = -1;
    let pinTo = -1;
    for (const t of times) {
      const m = moonAt(t);
      if (!m) continue;
      if (splice && t >= depMs && pinFrom < 0) pinFrom = ring.length;
      if (splice && t <= arrMs) pinTo = ring.length;
      ring.push(eciToScene(m.moonPosKm));
    }
    // The Moon is drawn at moonAt(view time) and is never shifted, so the ring must stay exact
    // wherever the Moon can be: the middle 80 % (about ±11 days around the mission, covering launch
    // to the end of the stay) and the flight. Only the outer ~3 days at each end bend to close the loop.
    const last = Math.max(1, ring.length - 1);
    const flightPinned = pinFrom > 0 && pinTo > pinFrom && pinTo < last;
    const from = Math.min(RING_EXACT_FROM, flightPinned ? pinFrom / last : 1);
    const to = Math.max(1 - RING_EXACT_FROM, flightPinned ? pinTo / last : 0);
    const pts = ring.length > 1 ? closeLoopBothEnds(ring, from, to) : ring;
    const a = new THREE.Vector3(...(pts[0] ?? [384.4, 0, 0]));
    const b = new THREE.Vector3(...(pts[Math.floor(pts.length / 4)] ?? [0, 0, 384.4]));
    const n = new THREE.Vector3().crossVectors(a, b);
    if (n.lengthSq() < 1e-6) n.set(0, 1, 0);
    n.normalize();
    return { orbitPoints: pts, orbitNormal: [n.x, n.y, n.z] as Vec3 };
  }, [trajectory, sample, moonAt, orbitCenterUtc, isDynamicSolver]);

  const arrivalSitePos = useMemo(() => {
    const s = selectedPoint ?? (selectedSiteId ? sites.find((site) => site.id === selectedSiteId) : undefined);
    if (!s) return null;
    return moonFixedToGroup(latLonToMoonFixed(s.latDeg, s.lonDeg, 0));
  }, [sites, selectedSiteId, selectedPoint?.latDeg, selectedPoint?.lonDeg]); // eslint-disable-line react-hooks/exhaustive-deps


  const arrivalSiteNormal: Vec3 | null = useMemo(() => {
    if (!arrivalSitePos) return null;
    const n = new THREE.Vector3(...arrivalSitePos).applyQuaternion(arrivalQuaternion).normalize();
    return [n.x, n.y, n.z];
  }, [arrivalSitePos, arrivalQuaternion]);

  const exactLandingWorldPos = useMemo(() => {
    if (!arrivalMoonPos || !arrivalSitePos) return null;
    return new THREE.Vector3(...arrivalSitePos)
      .applyQuaternion(arrivalQuaternion)
      .add(new THREE.Vector3(...arrivalMoonPos));
  }, [arrivalMoonPos, arrivalSitePos, arrivalQuaternion]);

  const lunarTraveledLineObj = useMemo(() => {
    // Only the ephemeris trail matches the blue ring; the placeholder solver's guess is not drawn.
    if (!trajectory || !arrivalMoonPos || !isDynamicSolver) return null;
    const pts: THREE.Vector3[] = [];
    const segs = MOON_TRAIL_SEGS;
    const depMs = Date.parse(trajectory.departureUtc);
    const arrMs = Date.parse(trajectory.arrivalUtc);
    for (let i = 0; i <= segs; i++) {
      const m = moonAt(depMs + (i / segs) * (arrMs - depMs));
      if (!m) return null; // a gap in the ephemeris: no trail rather than one off the ring
      const p = eciToScene(m.moonPosKm);
      pts.push(new THREE.Vector3(p[0], p[1], p[2]));
    }
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    geom.setDrawRange(0, 0);
    const mat = new THREE.LineBasicMaterial({
      color: "#fde68a",
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const line = new THREE.Line(geom, mat);
    line.frustumCulled = false;
    line.renderOrder = 2;
    return line;
  }, [trajectory, arrivalMoonPos, departureMoonPos, isDynamicSolver, moonAt]);

  const { displayPoints, flightTimesS, velocityDashLineObj, traveledLineObj } = useMemo(() => {
    if (!trajectory || trajectory.points.length < 2) {
      return {
        displayPoints: [] as THREE.Vector3[],
        flightTimesS: [] as number[],
        velocityDashLineObj: null as THREE.LineSegments | null,
        traveledLineObj: null as THREE.Line | null,
      };
    }
    const curveData = buildTrajectoryCurveData(
      trajectory,
      isDynamicSolver,
      windowRotQuat,
      exactLandingWorldPos,
      moonAt,
    );
    const dense = curveData.points;
    const dashLine = buildVelocityDashLine(curveData);

    const geom = new THREE.BufferGeometry().setFromPoints(dense);
    geom.setDrawRange(0, 0);
    const mat = new THREE.LineBasicMaterial({
      color: "#fbbf24",
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    const line = new THREE.Line(geom, mat);
    line.frustumCulled = false;
    line.renderOrder = 2;
    return {
      displayPoints: dense,
      flightTimesS: curveData.timesS,
      velocityDashLineObj: dashLine,
      traveledLineObj: line,
    };
  }, [trajectory, isDynamicSolver, windowRotQuat, exactLandingWorldPos, moonAt]);

  // In flight, the Moon is at its real position at the mission time of the curve point the flight has
  // reached (the curve's progress is not linear in time). Null outside the flight or without a real
  // (dynamic) trajectory; the placeholder solver keeps the old interpolated glide.
  const flightMoonState = useMemo(() => {
    const p = THREE.MathUtils.clamp(trajectoryProgress, 0, 1);
    if (!trajectory || !isDynamicSolver || p <= 0 || p >= 1 || flightTimesS.length < 2) return null;
    const f = p * (flightTimesS.length - 1);
    const i = Math.min(Math.floor(f), flightTimesS.length - 2);
    const tS = THREE.MathUtils.lerp(flightTimesS[i], flightTimesS[i + 1], f - i);
    return { state: moonAt(Date.parse(trajectory.departureUtc) + tS * 1000), tS };
  }, [trajectory, isDynamicSolver, trajectoryProgress, flightTimesS, moonAt]);

  // Share of the flight's time elapsed (drives the yellow "Moon so far" arc).
  const moonMoveAlpha = useMemo(() => {
    const clamped = THREE.MathUtils.clamp(trajectoryProgress, 0, 1);
    if (flightMoonState && trajectory) {
      const total = (Date.parse(trajectory.arrivalUtc) - Date.parse(trajectory.departureUtc)) / 1000;
      return THREE.MathUtils.clamp(flightMoonState.tS / Math.max(1, total), 0, 1);
    }
    return computeMoonMoveAlpha(clamped);
  }, [trajectoryProgress, flightMoonState, trajectory]);

  const movingMoonPos: Vec3 = useMemo(() => {
    if (currentTimeUtc && currentMoonState && (!trajectory || trajectoryProgress <= 0 || trajectoryProgress >= 1)) {
      return eciToScene(currentMoonState.moonPosKm);
    }
    if (flightMoonState?.state) return eciToScene(flightMoonState.state.moonPosKm);
    if (!trajectory || !arrivalMoonPos || moonMoveAlpha <= 0) return departureMoonPos;
    return slerpOrbitPosition(departureMoonPos, arrivalMoonPos, moonMoveAlpha);
  }, [trajectory, arrivalMoonPos, moonMoveAlpha, departureMoonPos, currentTimeUtc, trajectoryProgress, currentMoonState, flightMoonState]);

  const moonQuaternion = useMemo(() => {
    if (currentTimeUtc && currentMoonState && (!trajectory || trajectoryProgress <= 0 || trajectoryProgress >= 1)) {
      return moonQuatToScene(currentMoonState.moonQuat);
    }
    if (flightMoonState?.state) return moonQuatToScene(flightMoonState.state.moonQuat);
    if (!trajectory || moonMoveAlpha <= 0) return departureQuaternion;
    return departureQuaternion.clone().slerp(arrivalQuaternion, moonMoveAlpha);
  }, [trajectory, moonMoveAlpha, departureQuaternion, arrivalQuaternion, currentTimeUtc, trajectoryProgress, currentMoonState, flightMoonState]);

  const moonSiteNormal: Vec3 | null = useMemo(() => {
    if (!arrivalSitePos) return null;
    const n = new THREE.Vector3(...arrivalSitePos).applyQuaternion(moonQuaternion).normalize();
    return [n.x, n.y, n.z];
  }, [arrivalSitePos, moonQuaternion]);


  useEffect(() => {
    const clamped = THREE.MathUtils.clamp(trajectoryProgress, 0, 1);
    if (traveledLineObj && displayPoints.length > 1) {
      const maxVerts = displayPoints.length;
      const count = clamped > 0.002 ? Math.min(maxVerts, Math.max(2, Math.round(clamped * (maxVerts - 1)) + 1)) : 0;
      traveledLineObj.geometry.setDrawRange(0, count);
    }
    if (lunarTraveledLineObj) {
      const showTraveledMoonArc = isLaunching || clamped > 0.001 || focus !== "moon";
      const count =
        showTraveledMoonArc && moonMoveAlpha > 0.005
          ? Math.min(97, Math.max(2, Math.round(moonMoveAlpha * 96) + 1))
          : 0;
      lunarTraveledLineObj.geometry.setDrawRange(0, count);
    }
  }, [traveledLineObj, displayPoints.length, lunarTraveledLineObj, trajectoryProgress, moonMoveAlpha, isLaunching, focus]);

  useEffect(() => {
    return () => {
      if (traveledLineObj) {
        traveledLineObj.geometry.dispose();
        (traveledLineObj.material as THREE.Material).dispose();
      }
      if (velocityDashLineObj) {
        velocityDashLineObj.geometry.dispose();
        (velocityDashLineObj.material as THREE.Material).dispose();
      }
      if (lunarTraveledLineObj) {
        lunarTraveledLineObj.geometry.dispose();
        (lunarTraveledLineObj.material as THREE.Material).dispose();
      }
    };
  }, [traveledLineObj, velocityDashLineObj, lunarTraveledLineObj]);

  const { shipPos, shipHeading } = useMemo(() => {
    if (displayPoints.length < 2) {
      return {
        shipPos: null,
        shipHeading: [0, 1, 0] as Vec3,
      };
    }
    const maxIdx = displayPoints.length - 1;
    const p = THREE.MathUtils.clamp(trajectoryProgress, 0, 1);
    const f = p * maxIdx;
    const i0 = Math.min(maxIdx - 1, Math.floor(f));
    const i1 = i0 + 1;
    const frac = f - i0;
    const pt = displayPoints[i0].clone().lerp(displayPoints[i1], frac);
    const tan = displayPoints[i1].clone().sub(displayPoints[i0]);
    if (tan.lengthSq() < 1e-9 && i1 + 1 <= maxIdx) {
      tan.copy(displayPoints[i1 + 1]).sub(displayPoints[i0]);
    }
    if (tan.lengthSq() < 1e-9) tan.set(0, 1, 0);
    else tan.normalize();

    const slerpDir = (a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 => {
      const ua = a.clone().normalize();
      const ub = b.clone().normalize();
      const d = ua.dot(ub);
      const q = new THREE.Quaternion();
      if (d < -0.999) {
        const ortho = Math.abs(ua.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
        const ax = ortho.cross(ua).normalize();
        q.setFromAxisAngle(ax, Math.PI * THREE.MathUtils.clamp(t, 0, 1));
      } else {
        const qFull = new THREE.Quaternion().setFromUnitVectors(ua, ub);
        q.slerp(qFull, THREE.MathUtils.clamp(t, 0, 1));
      }
      return ua.applyQuaternion(q).normalize();
    };

    const uPad = displayPoints[0].lengthSq() > 1e-6 ? displayPoints[0].clone().normalize() : new THREE.Vector3(0, 1, 0);
    const moonCenter = new THREE.Vector3(...movingMoonPos);
    const rawMoonRad = pt.clone().sub(moonCenter);
    const uMoonRad = rawMoonRad.lengthSq() > 1e-6 ? rawMoonRad.normalize() : new THREE.Vector3(0, 1, 0);
    const uVertical = moonSiteNormal ? new THREE.Vector3(...moonSiteNormal).normalize() : uMoonRad;

    let att = tan.clone();
    if (p < 0.022) {
      att = slerpDir(uPad, tan, smootherstep(p / 0.022));
    } else if (p < 0.68) {
      att = tan.clone();
    } else if (p < 0.72) {
      let midAxis = uMoonRad.clone();
      if (Math.abs(midAxis.dot(tan)) > 0.96) {
        const ref = Math.abs(tan.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
        midAxis = new THREE.Vector3().crossVectors(tan, ref).normalize();
      }
      const flipU = smootherstep((p - 0.68) / 0.04);
      att =
        flipU < 0.5
          ? slerpDir(tan, midAxis, flipU * 2)
          : slerpDir(midAxis, tan.clone().negate(), (flipU - 0.5) * 2);
    } else if (p < 0.86) {
      // LOI Braking burn & lunar capture orbit: retrograde thrust against velocity
      att = tan.clone().negate();
    } else {
      // Powered Descent (0.86 -> 1.00): smoothly transition from retrograde braking to vertical upright landing
      const pitchU = smootherstep((p - 0.86) / 0.11);
      att = pitchU >= 1 ? uVertical.clone() : slerpDir(tan.clone().negate(), uVertical, pitchU);
    }

    const shipPoint =
      p >= 1 && arrivalSitePos
        ? new THREE.Vector3(...arrivalSitePos).applyQuaternion(moonQuaternion).add(moonCenter)
        : pt;

    return {
      shipPos: [shipPoint.x, shipPoint.y, shipPoint.z] as Vec3,
      shipHeading: [att.x, att.y, att.z] as Vec3,
    };
  }, [displayPoints, trajectoryProgress, movingMoonPos, moonSiteNormal, arrivalSitePos, moonQuaternion]);

  const earthEpochUtc = currentTimeUtc ?? (trajectory?.departureUtc ?? sample?.utc ?? "2027-03-01T00:00:00Z");
  const earthSpinY = useMemo(() => gmstRad(Date.parse(earthEpochUtc)), [earthEpochUtc]);

  const launchPadPos: Vec3 = useMemo(() => {
    if (trajectory && trajectory.points.length > 0) {
      return eciToScene(trajectory.points[0].posKm);
    }
    return eciToScene(earthSiteEciKm(launchSite.latDeg, launchSite.lonDeg, earthEpochUtc));
  }, [trajectory, launchSite.latDeg, launchSite.lonDeg, earthEpochUtc]);

  // Shared procedural Sun + LOLA 4K slope grid for physical heatmap layers
  const sunSprite = useMemo(() => {
    const s = createSunSprite();
    s.scale.setScalar((2 * SUN_RADIUS_KM * k) / SUN_CORE_FRACTION);
    return s;
  }, []);
  const [slopeGrid, setSlopeGrid] = useState<Float32Array | null>(null);
  const layerTex = useMemo(
    () => createLunarLayerTexture(activeLayer, sites, { slopeGrid, subSolar, subEarth }),
    [activeLayer, sites, slopeGrid, subSolar, subEarth],
  );

  useEffect(() => {
    if (typeof Image === "undefined" || typeof document === "undefined") return;
    let active = true;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!active) return;
      const gw = 360;
      const gh = 180;
      const canvas = document.createElement("canvas");
      canvas.width = gw;
      canvas.height = gh;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, gw, gh);
      const rgba = ctx.getImageData(0, 0, gw, gh).data;
      const grid = new Float32Array(gw * gh);
      for (let i = 0; i < gw * gh; i++) {
        const dhE = ((rgba[i * 4] - 128) / 127) * 0.8;
        const dhN = ((rgba[i * 4 + 1] - 128) / 127) * 0.8;
        const slopeDeg = Math.atan(Math.hypot(dhE, dhN)) * (180 / Math.PI);
        grid[i] = THREE.MathUtils.clamp(slopeDeg / 20, 0.04, 0.98);
      }
      setSlopeGrid(grid);
    };
    img.src = "/moon/moon_slope_4k.png";
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    sunSprite.position.set(sunVisualPos[0], sunVisualPos[1], sunVisualPos[2]);
  }, [sunSprite, sunVisualPos]);

  useEffect(() => {
    // The Sun texture is shared and cached across scenes; only the material is ours.
    return () => sunSprite.material.dispose();
  }, [sunSprite]);

  useEffect(() => {
    return () => {
      layerTex?.dispose();
    };
  }, [layerTex]);

  const [imageLayerTex, setImageLayerTex] = useState<THREE.CanvasTexture | null>(null);
  useEffect(() => {
    if (!layerImageUrl || typeof Image === "undefined") {
      setImageLayerTex(null);
      return;
    }
    let active = true;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (active) setImageLayerTex(createImageLayerTexture(img));
    };
    img.onerror = () => {
      if (active) setImageLayerTex(null);
    };
    img.src = layerImageUrl;
    return () => {
      active = false;
    };
  }, [layerImageUrl]);

  useEffect(() => {
    return () => {
      imageLayerTex?.dispose();
    };
  }, [imageLayerTex]);

  const overlayTex = layerImageUrl ? imageLayerTex : layerTex;

  const arrivalFade = useMemo(() => {
    const clamped = THREE.MathUtils.clamp(trajectoryProgress, 0, 1);
    if (clamped >= 0.72) return 0;
    if (clamped <= 0.58) return 1;
    return 1 - THREE.MathUtils.smoothstep(clamped, 0.58, 0.72);
  }, [trajectoryProgress]);

  const trajectoryKey = `${trajectory?.departureUtc ?? ""}:${Boolean(arrivalMoonPos)}`;

  return (
    <Canvas
      dpr={[1, 2]}
      gl={{ antialias: true, logarithmicDepthBuffer: true, powerPreference: "high-performance" }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.ACESFilmicToneMapping;
      }}
      camera={{
        position: [movingMoonPos[0] - 5, movingMoonPos[1] + 1, movingMoonPos[2] + 3],
        near: 0.01,
        far: 1e7,
        fov: 54,
      }}
    >
      <color attach="background" args={["#020306"]} />
      <Suspense fallback={null}>
        <GalaxySkybox radius={550_000} />
      </Suspense>
      <ambientLight intensity={0.18} />
      <hemisphereLight args={["#b6c8e0", "#080b12", 0.18]} />
      <directionalLight position={sunDirRaw} intensity={3.4} color="#fff8eb" />

      {/* Shared procedural Sun (photosphere + glare) at its true position and size */}
      <primitive object={sunSprite} />

      {/* Moon Orbital Path around Earth */}
      {orbitPoints.length > 1 && (
        <Line points={orbitPoints} color="#38bdf8" lineWidth={2} transparent opacity={0.68} depthWrite={false} />
      )}
      {lunarTraveledLineObj && <primitive object={lunarTraveledLineObj} />}

      {/* Physically based GLSL Earth + Atmosphere + Real & Translucent Arrival Moon */}
      <RealisticBodies
        movingMoonPos={movingMoonPos}
        moonQuaternion={moonQuaternion}
        arrivalMoonPos={trajectory ? arrivalMoonPos : null}
        arrivalQuaternion={arrivalQuaternion}
        arrivalFade={arrivalFade}
        arrivalSitePos={arrivalSitePos}
        sunDirRaw={sunDirRaw}
        earthSpinY={earthSpinY}
        earthEpochUtc={earthEpochUtc}
        launchPadPos={launchPadPos}
        showGrid={showGrid}
        layerTex={overlayTex}
        sites={(isLaunching || trajectoryProgress > 0.001) && selectedSiteId ? sites.filter((s) => s.id === selectedSiteId) : sites}
        selectedSiteId={selectedSiteId}
        onSelectSite={onSelectSite}
        selectedPoint={selectedPoint}
        onSelectPoint={onSelectPoint}
        onStandOnPoint={onStandOnPoint}
        compareMarkers={compareMarkers}
        highlightMarkers={layerImageUrl ? layerHighlights : undefined}
      />

      {/* Transfer Trajectory (velocity-proportional dashed path + zero-alloc gold traveled arc) */}
      {velocityDashLineObj && <primitive object={velocityDashLineObj} />}
      {traveledLineObj && <primitive object={traveledLineObj} />}

      {/* Rocket Marker */}
      {shipPos && (
        <RocketMarker
          position={shipPos}
          heading={shipHeading}
          isFlying={isLaunching && trajectoryProgress > 0 && trajectoryProgress < 1}
          progress={trajectoryProgress}
        />
      )}

      {/* Touchdown smoke: dust cloud around the footpads when the lander reaches the surface */}
      {shipPos && <LandingSmoke position={shipPos} heading={shipHeading} progress={trajectoryProgress} />}

      <CameraRig
        focus={focus}
        moonPos={movingMoonPos}
        departureMoonPos={departureMoonPos}
        arrivalMoonPos={arrivalMoonPos}
        sunPos={sunVisualPos}
        orbitNormal={orbitNormal}
        trajectoryProgress={trajectoryProgress}
        timeIndex={timeIndex}
        selectedSiteId={selectedSiteId}
        trajectoryKey={trajectoryKey}
        moonSiteNormal={moonSiteNormal}
        arrivalSiteNormal={arrivalSiteNormal}
        shipPos={shipPos}
        hasBodies={samples.length > 0}
      />
    </Canvas>
  );
}
