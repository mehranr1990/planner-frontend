import type { SharedContext } from "./context";
import { createApiSh1, type Sh1Repository } from "./sh1";
import { createApiSh2, type Sh2Repository } from "./sh2";
import { createApiSh3, type Sh3Repository } from "./sh3";
import { createApiSh4a, type Sh4aRepository } from "./sh4a";
import { createApiSh4b, type Sh4bRepository } from "./sh4b";
import { createApiSh5, type Sh5Repository } from "./sh5";
import { createApiSh6, type Sh6Repository } from "./sh6";

/*
 * P08 Shared completion. One repository per workstream, composed once by the live
 * messaging adapter (`createApiMessaging`). Mock Mode has none (controls are not offered).
 *  sh1  conversation recovery, media timeline, media changes (polling)
 *  sh2  messaging search, media search, message and media-message revisions
 *  sh3  member update, threads, conversation attachments, receipts, notification settings, deliveries
 *  sh4a meeting busy visibility, meeting update, invitations, member removal, meeting attachments
 *  sh4b agenda history and summary, action-item release, task conversion
 *  sh5  announcement withdraw, pin, schedule cancel, attachments
 *  sh6  channel creation and roster invitations (BE-04)
 */
export interface SharedRepository {
  sh1: Sh1Repository;
  sh2: Sh2Repository;
  sh3: Sh3Repository;
  sh4a: Sh4aRepository;
  sh4b: Sh4bRepository;
  sh5: Sh5Repository;
  sh6: Sh6Repository;
}

export function createApiShared(context: SharedContext): SharedRepository {
  return {
    sh1: createApiSh1(context),
    sh2: createApiSh2(context),
    sh3: createApiSh3(context),
    sh4a: createApiSh4a(context),
    sh4b: createApiSh4b(context),
    sh5: createApiSh5(context),
    sh6: createApiSh6(context),
  };
}
