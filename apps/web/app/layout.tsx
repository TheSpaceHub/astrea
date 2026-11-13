import type { ReactNode } from "react";
import "./globals.css";
import { AppStateProvider } from "@/lib/app-state";
import { Nav } from "@/components/Nav";

export const metadata = { title: "Lunar Planner", description: "Compare lunar landing sites and dates" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AppStateProvider>
          <Nav />
          <main>{children}</main>
        </AppStateProvider>
      </body>
    </html>
  );
}
