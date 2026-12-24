import { notFound } from "next/navigation";
import { isLiveApi } from "@/api/runtime";
import { AlbumScreen } from "@/features/social/album/album-screen";

// Localised from the preferences cookie, like every shell route: opt out of
// instant validation (see the root layout).
export const instant = false;

/** SO-11 · Album photos + lightbox */
export default function Page() {
  // Photo albums are deferred (GD-21 / FND-8): not reachable against the live API.
  if (isLiveApi()) notFound();
  return <AlbumScreen />;
}
