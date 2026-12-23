"use client";

import { useMessagingAvailable, useMessagingRepository } from "../messaging-provider";
import type { SharedRepository } from "./shared-repository";

/** The P08 repositories, or undefined in Mock Mode / signed-out (controls are then not offered). */
export function useShared(): SharedRepository | undefined {
  const repository = useMessagingRepository();
  return useMessagingAvailable() ? repository.shared : undefined;
}
