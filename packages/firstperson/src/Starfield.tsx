"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  BufferGeometry,
  CanvasTexture,
  Float32BufferAttribute,
  Group,
  PointsMaterial,
} from "three";
import catalog from "./data/gaia-visible-v1.json";

const SKY_RADIUS = 15000;
const MAX_GAIA_MAGNITUDE = 9;

function srgbToLinear(channel: number) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function srgbByteToLinear(channel: number) {
  return srgbToLinear(channel);
}

function makeStarGeometry(stars = catalog.stars) {
  const positions = new Float32Array(stars.length * 3);
  const colors = new Float32Array(stars.length * 3);

  stars.forEach(([x, y, z, magnitude, rgb], index) => {
    positions.set([x * SKY_RADIUS, y * SKY_RADIUS, z * SKY_RADIUS], index * 3);

    const brightness = Math.max(0.12, Math.min(1, (6.2 - magnitude) / 7.4));
    const red = (rgb >> 16) & 0xff;
    const green = (rgb >> 8) & 0xff;
    const blue = rgb & 0xff;
    colors.set(
      [
        srgbToLinear(red) * brightness,
        srgbToLinear(green) * brightness,
        srgbToLinear(blue) * brightness,
      ],
      index * 3,
    );
  });

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return geometry;
}

function makeGaiaBestGeometry(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 12 || String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== "LPST") {
    throw new Error("Invalid Gaia LPST catalog header");
  }
  const version = view.getUint32(4, true);
  const recordCount = view.getUint32(8, true);
  const recordBytes = 28;
  if (version !== 1 || 12 + recordCount * recordBytes > view.byteLength) {
    throw new Error("Unsupported or truncated Gaia LPST catalog");
  }

  let visibleCount = 0;
  for (let i = 0; i < recordCount; i += 1) {
    if (view.getFloat32(12 + i * recordBytes + 12, true) <= MAX_GAIA_MAGNITUDE) visibleCount += 1;
  }
  const positions = new Float32Array(visibleCount * 3);
  const colors = new Float32Array(visibleCount * 3);
  let outputIndex = 0;
  for (let i = 0; i < recordCount; i += 1) {
    const offset = 12 + i * recordBytes;
    const magnitude = view.getFloat32(offset + 12, true);
    if (magnitude > MAX_GAIA_MAGNITUDE) continue;
    const x = view.getFloat32(offset, true);
    const y = view.getFloat32(offset + 4, true);
    const z = view.getFloat32(offset + 8, true);
    const distance = Math.hypot(x, y, z) || 1;
    positions.set([(x / distance) * SKY_RADIUS, (y / distance) * SKY_RADIUS, (z / distance) * SKY_RADIUS], outputIndex * 3);

    const brightness = Math.min(1, 10 ** (-0.4 * (magnitude - 1)));
    colors.set([
      srgbByteToLinear(view.getUint8(offset + 16)) * brightness,
      srgbByteToLinear(view.getUint8(offset + 17)) * brightness,
      srgbByteToLinear(view.getUint8(offset + 18)) * brightness,
    ], outputIndex * 3);
    outputIndex += 1;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return geometry;
}

function makeGlowTexture() {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const glow = context.createRadialGradient(32, 32, 0, 32, 32, 32);
  glow.addColorStop(0, "rgba(255,255,255,1)");
  glow.addColorStop(0.12, "rgba(255,255,255,.9)");
  glow.addColorStop(0.42, "rgba(255,255,255,.25)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = glow;
  context.fillRect(0, 0, 64, 64);
  return new CanvasTexture(canvas);
}

/** Gaia DR3 stars plotted by their equatorial direction, apparent magnitude, and source color. */
export function Starfield() {
  const sky = useRef<Group>(null);
  const [geometry, setGeometry] = useState(() => makeStarGeometry());
  const glow = useMemo(makeGlowTexture, []);
  useEffect(() => {
    let cancelled = false;
    fetch("/gaia/gaia-dr3-best-v1.bin")
      .then((response) => {
        if (!response.ok) throw new Error(`Gaia DR3 data failed: ${response.status}`);
        return response.arrayBuffer();
      })
      .then((buffer) => {
        const bestCatalog = makeGaiaBestGeometry(buffer);
        if (cancelled) bestCatalog.dispose();
        else setGeometry(bestCatalog);
      })
      .catch((error) => console.error(error));
    return () => { cancelled = true; };
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useFrame(() => {
    if (!sky.current) return;
    const lunarSiderealDayMs = 27.321661 * 86_400_000;
    sky.current.rotation.y = ((Date.now() / lunarSiderealDayMs) * Math.PI * 2) % (Math.PI * 2);
  });
  const starMaterial = useMemo(
    () =>
      new PointsMaterial({
        size: 2.4,
        map: glow ?? undefined,
        vertexColors: true,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
        sizeAttenuation: false,
        blending: AdditiveBlending,
        toneMapped: false,
      }),
    [glow],
  );

  return (
    <group ref={sky}>
      <points geometry={geometry} material={starMaterial} frustumCulled={false} />
    </group>
  );
}
