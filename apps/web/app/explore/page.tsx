"use client";
/**
 * Old "Stand on the Moon" route. The surface view now opens from the Moon globe (double-click a
 * yellow site marker); this route keeps old links working by opening it full screen there.
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAppState } from "@/lib/app-state";

export default function ExplorePage() {
  const router = useRouter();
  const { setSurfaceMode, setLandingPending } = useAppState();
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("landing") === "1") setLandingPending(true);
    setSurfaceMode("full");
    router.replace("/");
  }, [router, setSurfaceMode, setLandingPending]);
  return null;
}
