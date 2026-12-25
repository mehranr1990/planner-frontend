"use client";

import { createContext, useContext } from "react";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";

/*
 * Optional content-search provider for the command palette. Online it is absent and the palette keeps using
 * `useRepositories().personalGap`. The local tree provides a search-only implementation here, so the palette can
 * search local data without exposing a fake `personalGap` (other screens read that as "live API") to the rest of the app.
 */
export const PaletteSearchContext = createContext<PersonalGapServices | null>(null);

export function usePaletteSearchGap(): PersonalGapServices | null {
  return useContext(PaletteSearchContext);
}
