"use client";
/**
 * Dedicated Spacecraft configuration route (/spacecraft).
 * Hosts the Lunar Mission Architecture configurator and returns to the 3D globe on confirm/close.
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { VehicleSelectorModal } from "@/components/VehicleSelectorModal";
import { useAppState } from "@/lib/app-state";

export default function SpacecraftPage() {
  const router = useRouter();
  const { launchVehicle, setLaunchVehicle, setVehicleModalOpen } = useAppState();

  useEffect(() => {
    setVehicleModalOpen(false);
  }, [setVehicleModalOpen]);

  return (
    <div className="spacecraft-page">
      <VehicleSelectorModal
        open={true}
        initial={launchVehicle}
        onClose={() => router.push("/")}
        onConfirm={(cfg) => {
          setLaunchVehicle(cfg);
          router.push("/");
        }}
      />
    </div>
  );
}
