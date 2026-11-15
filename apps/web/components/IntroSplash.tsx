"use client";
/**
 * Intro on a fresh page load: the animated Astrea logo GIF on black, then a quick fade.
 * Pre-rendered at 50fps with a fixed palette (no dithering) so it stays smooth while
 * the 3D scene initializes underneath.
 */
import { useEffect, useState } from "react";

const HOLD_MS = 1350;
const FADE_MS = 320;

export function IntroSplash() {
  const [phase, setPhase] = useState<"show" | "fade" | "gone">("show");

  useEffect(() => {
    const fade = window.setTimeout(() => setPhase("fade"), HOLD_MS);
    const gone = window.setTimeout(() => setPhase("gone"), HOLD_MS + FADE_MS);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(gone);
    };
  }, []);

  if (phase === "gone") return null;
  return (
    <div className={`intro-splash${phase === "fade" ? " fading" : ""}`} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/brand/astrea-logo-intro.gif"
        width={1120}
        height={392}
        alt=""
        className="intro-splash-logo"
      />
    </div>
  );
}
