"use client";
/** WebGL cannot render on the server, so the 3D packages are loaded in the browser only. */
import dynamic from "next/dynamic";

export const SpaceScene = dynamic(() => import("@lunar/scene3d").then((m) => m.SpaceScene), { ssr: false });
export const SurfaceWorld = dynamic(() => import("@lunar/scene3d").then((m) => m.SurfaceWorld), { ssr: false });
export const TouchdownDust = dynamic(() => import("@lunar/scene3d").then((m) => m.TouchdownDust), { ssr: false });
export const FirstPersonView = dynamic(() => import("@lunar/firstperson").then((m) => m.FirstPersonView), { ssr: false });
export const MoonCentricScene = dynamic(() => import("@lunar/scene3d").then((m) => m.MoonCentricScene), { ssr: false });
export const PolarRiskMap3D = dynamic(() => import("@lunar/scene3d").then((m) => m.PolarRiskMap3D), { ssr: false });
