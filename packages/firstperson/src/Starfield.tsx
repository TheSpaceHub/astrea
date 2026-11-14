"use client";

import { useMemo } from "react";
import {
  AdditiveBlending,
  BufferGeometry,
  CanvasTexture,
  Float32BufferAttribute,
  PointsMaterial,
} from "three";
import catalog from "./data/gaia-visible-v1.json";

const SKY_RADIUS = 15000;

function srgbToLinear(channel: number) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function makeStarGeometry() {
  const positions = new Float32Array(catalog.count * 3);
  const colors = new Float32Array(catalog.count * 3);

  catalog.stars.forEach(([x, y, z, magnitude, rgb], index) => {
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
  const geometry = useMemo(makeStarGeometry, []);
  const glow = useMemo(makeGlowTexture, []);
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

  return <points geometry={geometry} material={starMaterial} frustumCulled={false} />;
}
