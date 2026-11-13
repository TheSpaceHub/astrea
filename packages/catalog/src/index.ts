import { z } from "zod";
import { Site, Spacecraft } from "@lunar/contracts";
import sitesJson from "./sites.json";
import spacecraftJson from "./spacecraft.json";

/** Parsed at import time: a typo in the JSON fails loudly instead of rendering nonsense. */
export const sites: Site[] = z.array(Site).parse(sitesJson);
export const spacecraft: Spacecraft[] = z.array(Spacecraft).parse(spacecraftJson);
export const siteById = (id: string) => sites.find((s) => s.id === id);
export const spacecraftById = (id: string) => spacecraft.find((s) => s.id === id);
