# P16 — Owner acceptance and recorded decisions

**Accepted by the owner with the explicit limitations below.** Accepted checkpoint: `a0339bbdc93d08bad1aa15bc327230f082717d6d` (Client branch `p16-individual-projects-files-backup`, based on published `3fd0d3b5c3261f21766ea01d41c2a0774de97b9f`). Acceptance does not turn any limitation into a PASS. `NEXT_PUBLIC_LOCAL_TAKEOVER` stays OFF; publishing the code is not permission to activate takeover or to deploy.

## Limitations that remain open / not done (NOT passed)
- Sign-in and account switching against the REAL Backend: the current evidence is a SYNTHETIC API stub only.
- Real phone, iPhone/Safari, a real microphone (WebKit voice was not run).
- Real browser storage quota (the Chromium override was ineffective; only an INJECTED storage failure and unit proofs exist).
- Browser-level proof of the 7-day expiry (purge and task-attachment release are unit-proven only).
- Human review of all Persian text (all Persian added in P16 is AI-written).
- Sync ON and real detection of membership changes: these belong to P17/P18 (the held-Project behaviour was exercised with a fixture).
- Takeover activation and any deployment: separate owner decisions.

## Decision for P17/P18: shared (collaborative) Projects offline — read-only snapshot
Recorded now; **NOT implemented and NOT part of P16**.
1. The downloaded copy of a shared Project and its fully downloaded files stay on the device for **offline viewing**.
2. On the next connection and Sync, the read-only snapshot is refreshed **only within the server's permissions** and shows **when it was last received**.
3. **Offline editing of a shared Project is not allowed for now.**
4. A file that has not been downloaded is **never presented as available offline**.
5. This does not make Team, Company, Social or Shared modules offline.
6. **P17/P18 design must explicitly examine what happens when access is revoked** (what is purged or kept on the device, what the person is told, what happens to local read-only copies and to unsent local edits of a Project that stopped being individual) before building it.
Relation to the existing held-Project behaviour (individual → collaborative): the held Project stays read-only and exportable; this decision extends the same "readable, never silently discarded, never edited offline" stance to Projects that were always shared.
