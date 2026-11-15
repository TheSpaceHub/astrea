import type { ReactNode } from "react";
import "./globals.css";
import { AppStateProvider } from "@/lib/app-state";
import { Nav } from "@/components/Nav";
import { SurfaceViewerHost } from "@/components/SurfaceViewer";
import { VehicleSelectorModal } from "@/components/VehicleSelectorModal";
import { IntroSplash } from "@/components/IntroSplash";

export const metadata = {
  title: "Astrea · Lunar Landing & Trajectory Planner",
  description: "Evaluate lunar landing sites, risk maps, spacecraft selection, and Earth-to-Moon trajectories",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <AppStateProvider>
          <Nav />
          <main>{children}</main>
          <SurfaceViewerHost />
          <VehicleSelectorModal />
          <IntroSplash />
        </AppStateProvider>
      </body>
    </html>
  );
}
