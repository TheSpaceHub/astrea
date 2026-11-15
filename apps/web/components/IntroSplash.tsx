"use client";
/**
 * Intro on a fresh page load: the animated Astrea logo on black for 3 s, then a quick fade.
 * It is server-rendered visible, so the app never flashes underneath; client-side navigation
 * keeps the root layout mounted, so it plays once per load.
 */
import { useEffect, useState } from "react";

const HOLD_MS = 3000;
const FADE_MS = 450;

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
      <img src="/brand/astrea-logo-animated.svg" alt="" className="intro-splash-logo" />
    </div>
  );
}
