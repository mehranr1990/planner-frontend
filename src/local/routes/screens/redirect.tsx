"use client";

import { useEffect } from "react";
import { localNavigate } from "../navigation";

/** Client replacement for redirect(): replaces the history entry, no document load. */
export default function RedirectScreen({ to }: { to: string }) {
  useEffect(() => {
    localNavigate(to, { replace: true });
  }, [to]);
  return null;
}
