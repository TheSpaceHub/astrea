/**
 * Imperative three.js builder for the Moon-centred scene. Used by the R3F wrapper
 * (`MoonCentricScene`) and by the standalone preview, so both render exactly the same thing.
 * The Moon sits at the origin; 1 unit = 1000 km; real sizes and distances (the Sun is drawn
 * closer than it is but with its true angular size).
 */
import * as THREE from "three";
import {
  EARTH_RADIUS_KM, EARTH_SHADOW_RADIUS_KM, KM_PER_UNIT, MOON_RADIUS_KM, SUN_RADIUS_KM,
  earthPath, frameQuats, latLonToLocal, localToLatLon, toFrame,
  type Frame, type LatLon, type SystemState, type Vec3,
} from "./model";
import {
  atmosphereFragment, earthFragment, earthVertex, moonFragment, moonVertex, starsFragment, starsVertex,
} from "./shaders";
import { createGaiaStarMaterial, ensureGaiaStars } from "../GalaxySkybox";

export const MOON_R = MOON_RADIUS_KM / KM_PER_UNIT;
export const EARTH_R = EARTH_RADIUS_KM / KM_PER_UNIT;
const SUN_DRAW_DIST = 60_000; // scene units; true angular size is preserved
const SKY_RADIUS = 150_000;

export interface SystemOptions {
  frame: Frame;
  showGrid: boolean;
  showEclipses: boolean;
  showOrbit: boolean;
  earthshine: number; // 0 = off; 1 = default (exaggerated vs reality so you can see it)
  /** Moon brightness multiplier (default 0.72). */
  exposure: number;
}
export const defaultOptions: SystemOptions = {
  frame: "inertial", showGrid: false, showEclipses: true, showOrbit: true, earthshine: 1, exposure: 0.72,
};

export interface MoonTextureUrls {
  color?: string;
  slope?: string;
  slopeScale?: number;
  anisotropy?: number;
}

/** Pick the 8k or 4k maps for this GPU. `base` is where 09_moon_textures.py published them. */
export function moonTextureUrls(base: string, maxTextureSize: number, anisotropy = 8): MoonTextureUrls {
  const k = maxTextureSize >= 8192 ? "8k" : "4k";
  // relief at 4k is plenty (the 8k PNG is ~40 MB); colour follows the GPU limit
  return { color: `${base}/moon_color_${k}.jpg`, slope: `${base}/moon_slope_4k.png`, anisotropy };
}

export type CameraPreset = "moon" | "fromEarth" | "fromSun" | "system" | "earth";
export type Focus = "moon" | "earth";

function discTexture(inner: string, outer: string, ring = false) {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.beginPath();
  g.arc(32, 32, ring ? 24 : 26, 0, Math.PI * 2);
  if (ring) { g.lineWidth = 8; g.strokeStyle = inner; g.stroke(); }
  else { g.fillStyle = inner; g.fill(); g.lineWidth = 6; g.strokeStyle = outer; g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function sunTexture() {
  const s = 512, c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d")!;
  const r = s / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  // the photosphere is the inner 1/12 of the sprite; the rest is glare
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.075, "rgba(255,253,245,1)");
  grad.addColorStop(0.085, "rgba(255,240,210,0.55)");
  grad.addColorStop(0.2, "rgba(255,210,150,0.16)");
  grad.addColorStop(0.5, "rgba(255,190,120,0.04)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const SUN_CORE_FRACTION = 0.08; // radius of the photosphere / half-size of the sprite

function makeStars(count = 9000) {
  // Deterministic PRNG so the sky is the same every time
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pos = new Float32Array(count * 3), col = new Float32Array(count * 3), size = new Float32Array(count);
  const galPole = new THREE.Vector3(0.2, 0.86, -0.47).normalize(); // a made-up Milky Way plane
  for (let i = 0; i < count; i++) {
    const v = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1);
    if (v.lengthSq() > 1 || v.lengthSq() < 1e-4) { i--; continue; }
    v.normalize();
    if (i % 5 < 2) { // squash 40% of stars towards the galactic plane
      const h = v.dot(galPole);
      v.addScaledVector(galPole, -h * 0.85).normalize();
    }
    v.multiplyScalar(SKY_RADIUS);
    pos.set([v.x, v.y, v.z], i * 3);
    const m = Math.pow(rnd(), 6); // few bright, many faint
    const temp = rnd();
    const tint = temp < 0.15 ? [1, 0.75, 0.55] : temp < 0.35 ? [1, 0.92, 0.8] : temp > 0.85 ? [0.7, 0.8, 1] : [1, 1, 1];
    const b = 0.25 + 1.6 * m;
    col.set([tint[0] * b, tint[1] * b, tint[2] * b], i * 3);
    size[i] = 1.2 + 3.2 * m;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uPixelRatio: { value: typeof window !== "undefined" ? window.devicePixelRatio : 1 } },
    vertexShader: starsVertex, fragmentShader: starsFragment,
    blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = -10;
  return pts;
}

const v3 = (a: Vec3) => new THREE.Vector3(a[0], a[1], a[2]);

export function createMoonCentricSystem() {
  const root = new THREE.Group();
  root.name = "moon-centric-system";

  // ---- Moon ----
  const moonUniforms = {
    uSunObj: { value: new THREE.Vector3(1, 0, 0) },
    uSunDist: { value: 1.5e5 },
    uSunRadius: { value: SUN_RADIUS_KM / KM_PER_UNIT },
    uEarthObj: { value: new THREE.Vector3(384, 0, 0) },
    uEarthShadowRadius: { value: EARTH_SHADOW_RADIUS_KM / KM_PER_UNIT },
    uCamObj: { value: new THREE.Vector3(5, 0, 0) },
    uEarthIllum: { value: 0.5 },
    uEarthshine: { value: 0.012 },
    uEclipses: { value: 1 },
    uGrid: { value: 0 },
    uExposure: { value: 1 },
    uColorMap: { value: null as THREE.Texture | null },
    uHasColor: { value: 0 },
    uSlopeMap: { value: null as THREE.Texture | null },
    uHasSlope: { value: 0 },
    uSlopeScale: { value: 0.8 },
    uRelief: { value: 1.5 },
    uTexel: { value: (2 * Math.PI) / 8192 },
  };
  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(MOON_R, 256, 128),
    new THREE.ShaderMaterial({ uniforms: moonUniforms, vertexShader: moonVertex, fragmentShader: moonFragment }),
  );
  moon.name = "moon";
  root.add(moon);

  // markers live in Moon-local coordinates so they turn with it
  const mkSprite = (tex: THREE.Texture, size: number) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: true, transparent: true }));
    s.scale.setScalar(size);
    s.visible = false;
    s.raycast = () => {}; // never intercept clicks meant for the Moon
    moon.add(s);
    return s;
  };
  const pickMarker = mkSprite(discTexture("#ff5a3c", "#ffffff", true), 0.03);
  const subSolarMarker = mkSprite(discTexture("#ffd24a", "#5a4300"), 0.018);
  const subEarthMarker = mkSprite(discTexture("#59c8ff", "#003a5a"), 0.018);

  // ---- Earth ----
  const earthGroup = new THREE.Group();
  earthGroup.name = "earth";
  const earthUniforms = {
    uSunObj: { value: new THREE.Vector3(1, 0, 0) },
    uSunDist: { value: 1.5e5 },
    uSunRadius: { value: SUN_RADIUS_KM / KM_PER_UNIT },
    uMoonObj: { value: new THREE.Vector3() },
    uMoonRadius: { value: MOON_R },
    uCamObj: { value: new THREE.Vector3() },
    uTime: { value: 0 },
    uEclipses: { value: 1 },
    uExposure: { value: 1 },
  };
  const earth = new THREE.Mesh(
    new THREE.SphereGeometry(EARTH_R, 128, 64),
    new THREE.ShaderMaterial({ uniforms: earthUniforms, vertexShader: earthVertex, fragmentShader: earthFragment }),
  );
  const atmoUniforms = {
    uSunObj: earthUniforms.uSunObj, uCamObj: { value: new THREE.Vector3() }, uExposure: earthUniforms.uExposure,
  };
  const atmosphere = new THREE.Mesh(
    new THREE.SphereGeometry(EARTH_R * 1.035, 96, 48),
    new THREE.ShaderMaterial({
      uniforms: atmoUniforms, vertexShader: earthVertex, fragmentShader: atmosphereFragment,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    }),
  );
  atmosphere.raycast = () => {};
  earthGroup.add(earth, atmosphere);
  root.add(earthGroup);

  // ---- Sun ----
  const sun = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sunTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false,
  }));
  sun.name = "sun";
  sun.raycast = () => {};
  root.add(sun);

  // ---- Sky (Gaia DR3 + Hipparcos real stars when loaded, procedural fallback until ready) ----
  const stars = makeStars();
  ensureGaiaStars((gaiaGeom) => {
    const oldGeo = stars.geometry;
    const oldMat = stars.material;
    stars.geometry = gaiaGeom;
    stars.material = createGaiaStarMaterial(typeof window !== "undefined" ? window.devicePixelRatio : 1);
    stars.scale.setScalar(SKY_RADIUS);
    oldGeo.dispose();
    if (Array.isArray(oldMat)) oldMat.forEach((m) => m.dispose());
    else oldMat.dispose();
  });
  root.add(stars);

  // ---- Earth's path around the Moon ----
  const orbitGeo = new THREE.BufferGeometry();
  const orbit = new THREE.Line(orbitGeo, new THREE.LineBasicMaterial({ color: 0x4f86c6, transparent: true, opacity: 0.55, depthWrite: false }));
  orbit.frustumCulled = false;
  orbit.raycast = () => {};
  root.add(orbit);
  let orbitKey = "";

  // scratch
  const qMoon = new THREE.Quaternion(), qMoonInv = new THREE.Quaternion(), qEarth = new THREE.Quaternion(), qEarthInv = new THREE.Quaternion();
  const sunDirW = new THREE.Vector3(), earthPosW = new THREE.Vector3(), tmp = new THREE.Vector3();
  let current: { state: SystemState; frame: Frame } | null = null;

  function update(state: SystemState, opts: SystemOptions, camera: THREE.Camera) {
    current = { state, frame: opts.frame };
    const q = frameQuats(state, opts.frame);
    qMoon.set(...q.moon); qMoonInv.copy(qMoon).invert();
    qEarth.set(...q.earth); qEarthInv.copy(qEarth).invert();

    earthPosW.copy(v3(toFrame(state, state.earthFromMoonKm, opts.frame)));
    const sunW = v3(toFrame(state, state.sunFromMoonKm, opts.frame));
    const sunDist = sunW.length();
    sunDirW.copy(sunW).normalize();

    moon.quaternion.copy(qMoon);
    earthGroup.position.copy(earthPosW);
    earth.quaternion.copy(qEarth);
    stars.quaternion.set(...q.sky);

    const sunAng = Math.asin(SUN_RADIUS_KM / KM_PER_UNIT / sunDist);
    sun.position.copy(sunDirW).multiplyScalar(SUN_DRAW_DIST);
    sun.scale.setScalar((2 * SUN_DRAW_DIST * Math.tan(sunAng)) / SUN_CORE_FRACTION);

    // Moon uniforms (object space)
    const mu = moonUniforms;
    mu.uSunObj.value.copy(sunDirW).applyQuaternion(qMoonInv);
    mu.uSunDist.value = sunDist;
    mu.uEarthObj.value.copy(earthPosW).applyQuaternion(qMoonInv);
    mu.uCamObj.value.copy(camera.position).applyQuaternion(qMoonInv);
    mu.uEarthIllum.value = state.earthIllum;
    mu.uEarthshine.value = 0.07 * opts.earthshine;
    mu.uEclipses.value = opts.showEclipses ? 1 : 0;
    mu.uGrid.value = opts.showGrid ? 1 : 0;
    mu.uExposure.value = opts.exposure;

    // Earth uniforms (object space, origin at Earth's centre)
    const eu = earthUniforms;
    tmp.copy(sunW).sub(earthPosW);
    eu.uSunDist.value = tmp.length();
    eu.uSunObj.value.copy(tmp).normalize().applyQuaternion(qEarthInv);
    eu.uMoonObj.value.copy(earthPosW).negate().applyQuaternion(qEarthInv);
    eu.uCamObj.value.copy(camera.position).sub(earthPosW).applyQuaternion(qEarthInv);
    atmoUniforms.uCamObj.value.copy(eu.uCamObj.value);
    eu.uTime.value = state.tDays;
    eu.uEclipses.value = opts.showEclipses ? 1 : 0;

    // markers
    subSolarMarker.visible = subEarthMarker.visible = opts.showGrid;
    subSolarMarker.position.set(...latLonToLocal(state.subSolar.latDeg, state.subSolar.lonDeg, MOON_R * 1.004));
    subEarthMarker.position.set(...latLonToLocal(state.subEarth.latDeg, state.subEarth.lonDeg, MOON_R * 1.004));

    // orbit path: recompute only when it would visibly change
    orbit.visible = opts.showOrbit;
    const key = `${opts.frame}:${Math.round(state.tDays * 4)}`;
    if (opts.showOrbit && key !== orbitKey) {
      orbitKey = key;
      const pts = earthPath(state.tDays, opts.frame);
      orbitGeo.setAttribute("position", new THREE.Float32BufferAttribute(pts.flat(), 3));
      orbitGeo.attributes.position.needsUpdate = true;
    }
  }

  /**
   * Real Moon maps from pipeline/steps/09_moon_textures.py (simple cylindrical, 0° lon in the
   * middle). Each map is optional: whatever fails to load keeps the procedural fallback.
   */
  function loadTextures(t: MoonTextureUrls) {
    const loader = new THREE.TextureLoader();
    const setup = (tex: THREE.Texture, srgb: boolean) => {
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = t.anisotropy ?? 8;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
    };
    if (t.color) {
      loader.load(t.color, (tex) => {
        setup(tex, true);
        moonUniforms.uColorMap.value?.dispose();
        moonUniforms.uColorMap.value = tex;
        moonUniforms.uHasColor.value = 1;
        moonUniforms.uTexel.value = (2 * Math.PI) / ((tex.image as { width: number }).width || 8192);
      }, undefined, () => console.warn(`[moon] colour map not found: ${t.color}`));
    }
    if (t.slope) {
      loader.load(t.slope, (tex) => {
        setup(tex, false);
        moonUniforms.uSlopeMap.value?.dispose();
        moonUniforms.uSlopeMap.value = tex;
        moonUniforms.uHasSlope.value = 1;
        if (t.slopeScale) moonUniforms.uSlopeScale.value = t.slopeScale;
      }, undefined, () => console.warn(`[moon] relief map not found: ${t.slope} (run pipeline/steps/09_moon_textures.py)`));
    }
  }

  /** World-space hit on the Moon -> selenographic coordinates. */
  function pointToLatLon(worldPoint: THREE.Vector3): LatLon {
    const p = moon.worldToLocal(worldPoint.clone());
    return localToLatLon([p.x, p.y, p.z]);
  }

  function pick(raycaster: THREE.Raycaster): LatLon | null {
    const hit = raycaster.intersectObject(moon, false)[0];
    return hit ? pointToLatLon(hit.point) : null;
  }

  function setPicked(ll: LatLon | null) {
    pickMarker.visible = !!ll;
    if (ll) pickMarker.position.set(...latLonToLocal(ll.latDeg, ll.lonDeg, MOON_R * 1.004));
  }

  /** Camera position and orbit target for a preset. */
  function presetView(kind: CameraPreset): { position: THREE.Vector3; focus: Focus } {
    const up = new THREE.Vector3(0, 1, 0);
    const e = earthPosW.clone().normalize();
    switch (kind) {
      case "fromEarth": return { focus: "moon", position: e.multiplyScalar(6.5) };
      case "fromSun": return { focus: "moon", position: sunDirW.clone().multiplyScalar(6.5) };
      case "system": {
        const side = new THREE.Vector3().crossVectors(e, up).normalize();
        return { focus: "moon", position: side.multiplyScalar(1050).addScaledVector(up, 380).addScaledVector(e, 190) };
      }
      case "earth": {
        const off = sunDirW.clone().multiplyScalar(0.8).addScaledVector(e, -0.6).addScaledVector(up, 0.2).normalize();
        return { focus: "earth", position: off.multiplyScalar(26).add(earthPosW) };
      }
      default: return {
        focus: "moon",
        position: e.clone().addScaledVector(sunDirW, 0.8).addScaledVector(up, 0.25).normalize().multiplyScalar(5.5),
      };
    }
  }

  function dispose() {
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        (mat as THREE.SpriteMaterial).map?.dispose();
        mat.dispose();
      }
      moonUniforms.uColorMap.value?.dispose();
      moonUniforms.uSlopeMap.value?.dispose();
    });
  }

  return {
    root, moon, earthGroup, sun,
    update, pick, pointToLatLon, setPicked, presetView, loadTextures, dispose,
    /** Current Earth / Sun positions in the scene, e.g. for labels. */
    get earthPosition() { return earthPosW; },
    get sunPosition() { return sun.position; },
    get state() { return current; },
  };
}

export type MoonCentricSystem = ReturnType<typeof createMoonCentricSystem>;

/** Anything with the OrbitControls surface we use (three's or three-stdlib's). */
export interface ControlsLike {
  target: THREE.Vector3;
  minDistance: number;
  rotateSpeed: number;
  zoomSpeed: number;
  enableRotate: boolean;
  update(): unknown;
}

/**
 * Keeps the orbit target on the focused body while it moves, animates presets (log-distance,
 * so a 6 -> 1000 unit zoom feels even), optionally pins the camera on the Moon-Earth line,
 * and slows rotation near the surface.
 */
export function createCameraRig(system: MoonCentricSystem, camera: THREE.Camera, controls: ControlsLike) {
  let focus: Focus = "moon";
  let follow = false;
  let fly: { fromT: THREE.Vector3; fromOff: THREE.Vector3; toOff: THREE.Vector3; t0: number } | null = null;
  const ORIGIN = new THREE.Vector3();
  const focusPos = () => (focus === "earth" ? system.earthPosition : ORIGIN);

  function flyTo(kind: CameraPreset, durationMs = 1400) {
    const v = system.presetView(kind);
    focus = v.focus;
    const fromOff = camera.position.clone().sub(controls.target);
    fly = {
      fromT: controls.target.clone(),
      fromOff: fromOff.lengthSq() > 1e-12 ? fromOff : v.position.clone().sub(focusPos()),
      toOff: v.position.clone().sub(focusPos()),
      t0: performance.now() - (durationMs === 0 ? 1e9 : 0),
    };
    duration = Math.max(durationMs, 1);
  }
  let duration = 1400;

  function update(now = performance.now()) {
    const tgt = focusPos();
    if (fly) {
      const k = Math.min(1, (now - fly.t0) / duration);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      const d0 = fly.fromOff.length(), d1 = fly.toOff.length();
      const off = fly.fromOff.clone().normalize().lerp(fly.toOff.clone().normalize(), e).normalize()
        .multiplyScalar(Math.exp(Math.log(d0) + (Math.log(d1) - Math.log(d0)) * e));
      controls.target.copy(fly.fromT).lerp(tgt, e);
      camera.position.copy(controls.target).add(off);
      if (k >= 1) fly = null;
    } else {
      camera.position.add(tgt.clone().sub(controls.target)); // ride along with a moving focus
      controls.target.copy(tgt);
      if (follow && focus === "moon") {
        camera.position.copy(system.earthPosition).normalize().multiplyScalar(camera.position.length());
      }
    }
    const r = focus === "earth" ? EARTH_R * 1.04 : MOON_R * 1.003;
    controls.minDistance = r;
    const alt = camera.position.distanceTo(controls.target) - r;
    controls.rotateSpeed = Math.min(1, Math.max(0.03, alt / r));
    controls.zoomSpeed = alt < 0.2 * r ? 0.4 : 1;
    controls.update();
  }

  return {
    flyTo, update,
    setFollow(v: boolean) { follow = v; controls.enableRotate = !v; if (v && focus !== "moon") flyTo("fromEarth"); },
    get focus() { return focus; },
  };
}
