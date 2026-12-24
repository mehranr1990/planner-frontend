import { Suspense } from "react";
import { GuestOfferLanding } from "@/features/invitations/guest-offer-landing";

// Localised from the preferences cookie, like every shell route: opt out of
// instant validation (see the root layout).
export const instant = false;

/** FND-3 · Signed-in recipient of a Project guest offer: explicit accept / decline. */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <GuestOfferLanding />
    </Suspense>
  );
}
