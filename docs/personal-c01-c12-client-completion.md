# Personal C01–C12 Client completion

2026-12-08, Asia/Tehran. Backend published commit **5074455fdd29c4bee805b1cd6968dd7e0c3ff8aa**, verified directly on origin/main; canonical SHA256 **c2e7cd8904fe7e2604c7d46b986e9349af20ab20fe29cfbc6863db62c46d1bba**, **1,589 operations**. 13 additions / 67 changed existing operations; **30** changed existing operations are in the Personal denominator (including deferred Sync). No Backend edits or deployment.

The publication prerequisite is cleared. Approved Client UI and production transport integration is implemented locally. **Deployed acceptance remains pending. Static browser inspection and DOM regressions are complete; hydrated deployed browser acceptance remains pending.** The previous checkpoint is retained in personal-c01-c12-evidence/prerequisite-checkpoint.md.

| Item | Implemented behavior |
| --- | --- |
| C01 | Settings reads the approved Personal catalog and effective policy. Read-only seven-day account grace / maximum 30-day backup expiry / resource rules, policy version and revision. Single policy means no fake selector or PUT. Existing deletion/recovery preserved. |
| C02 | Effective actor/workspace configuration, clientVersion=1, bounded transition refresh, fail-closed writes, server default priority by omission, explicit NONE/priority overrides; upload admission/limits; Backend-resolved implicit vs explicit locale. Existing data reads and cleanup remain available. |
| C03 | Central active/archive/all list, nullable hex color, rename, revision-checked archive/restore and separately confirmed removal. Existing archived Task associations and color metadata retained; active-only suggestions and adapter refusal of new archived assignment. |
| C04 | Queue-bound eligible localized category IDs/descriptions, pagination, loading/error/empty states, legacy text only on confirmed empty catalog. Historical category snapshots retained. |
| C05 | Target-kind reason catalog, explicit submission and explanation, stable reason IDs, empty legacy fallback, historical reason snapshot. Evidence remains separately consented. |
| C06 | Exact PROCESSING/SCAN_PENDING/AVAILABLE/UNAVAILABLE states plus downloadEligible. Bounded detail refresh, indeterminate upload progress, explicit status refresh; upload accepted is distinct from scan completion. |
| C07 | SYSTEM/DIRECT/GROUP/GLOBAL labels and filters; SECURITY uses Backend-provided SYSTEM mapping. nextFilterCursor continuation, cursor reset and actor-bound cache; independent preferences/read mutations preserved. |
| C08 | Capture detach creates durable intent; status queried even after voiceFileId becomes null. Stable receipt IDs, bounded reads, explicit FAILED retry with stable uncertain-command key, completed no-op display, navigation/reload recovery. No Client physical-delete replay. |
| C09 | Project Task/Goal/assignment/history/approval/invitation/notice/reference summaries in Work; Calendar occurrences and dated Tasks. Project identity stays independent. |
| C10 | Team-native work/Goals/disclosure references and Calendar, including Company-owned Team lineage. Project references never grant Project admission. |
| C11 | Admitted Company scope Goals, memberships/notices, financial/resource approvals and allocations; owned room bookings in Calendar. No Company-native Task engine or private Personal access. |
| C12 | Opt-in Social Goals, checklist commitments, activity, requests/invitations, notices and communication references; real Social Calendar activity/items. No Social Tasks or Meetings. |

| Measure | Count |
| --- | --- |
| trackedPersonalOperations | 371 |
| adapterBindings | 358 |
| uiConnected | 340 |
| browserOwnedCallbacks | 2 |
| ownerDeferred | 17 |
| backendBlocked | 0 |
| intentionallyUnsupported | 8 |
| legacySuperseded | 3 |
| auditedPostForms | 57 |
| implicitGetForms | 0 |
| canonicalSha256 | c2e7cd8904fe7e2604c7d46b986e9349af20ab20fe29cfbc6863db62c46d1bba |
| applicableChangedExisting | 30 |
| newClientOperations | 7 |
| conservativeLocallyVerifiedOperations | 73 |
| historicalLiveTotal | 180 |
| historicalCompatibleActive | 140 |
| newLiveVerifications | 0 |
| actualBackendLocalIntegration | 0 |

All seven new operations have meaningful callers: VoiceCleanupStatus → GET cleanup / POST retry; useUnifiedWork → Work filters/results; useUnifiedCalendar → existing Calendar plus My Day commitments; useUnifiedWorkload → Work/My Day cards; CatalogChoice → Support category and Report reason selection. The 30 changed existing rows and exact current bindings/callers are recorded in the operation matrix.

Work is the unified hub; its preserved Project feed is a separate view with existing read actions. Calendar retains its grid/day/week/month/agenda, selected-day mobile panel and Personal editors. My Day adds a compact external commitment list and workload; Personal Goals link to the Goal-filtered Work view without mixing progress/history.

Unknown estimates remain unknown; reservedMinutes is already unioned and is never added again to estimates. No utilization percentage is invented; independent existing My Day capacity remains separate. Queries bind actor, filters, account zone and opaque cursors, cancel superseded reads, have zero inactive retention, and purge projections on denial. External summaries are read-only and canonical destinations reauthorize. Missing destination routes are explicitly unavailable.

| Final quality gate | Exit |
| --- | --- |
| api-types | 0 |
| typecheck | 0 |
| lint | 0 |
| unit | 0 |
| build | 0 |
| audit | 0 |
Latest whole-file unit reconciliation: **2791 passed / 0 failed / 33 skipped, 368 files**. See local acceptance for run boundaries. Actual isolated Backend integration: 0; new deployed/live verification: 0.

Preservation: 28/28 retained untracked files and 51/51 historical evidence hashes match; owner compose unchanged=true. B01 LOCAL PASS — HISTORICAL ROOT CAUSE UNCONFIRMED — LIVE RECHECK PENDING; B02 OWNER-DEFERRED / UNRESOLVED; U03 OWNER-DEFERRED. Historical power-loss permanent resolution, real ClamAV and genuine Push delivery remain unverified.

See UI delta, source inventory, local acceptance, remaining boundaries and targeted live recheck plan. No subagents, automated E2E, dependency upgrade, production mutation, commit, push or deployment.
