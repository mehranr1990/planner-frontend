import fs from 'node:fs';
const file = 'tooling/personal-live/final/report.mjs';
let source = fs.readFileSync(file, 'utf8');
const replacements = [
  ['2026-12-09, Asia/Tehran.', 'Evidence collected 2026-12-09; reconciliation and additional adapter checks 2026-12-12, Asia/Tehran.'],
  ["date: '2026-12-09'", "date: '2026-12-12', primaryLiveEvidenceDate: '2026-12-09'"],
  ['Owner directive, 2026-12-09 Asia/Tehran', 'Owner directive retained; consolidated 2026-12-12 Asia/Tehran'],
  ['No new scan lifecycle or real ClamAV provider was established.', 'No new scan lifecycle or real ClamAV provider was established. Dependent scan/Voice assertion failures made no further requests and are blocked by upstream upload failure, rather than additional independent defects.'],
  ['New production notification diagnostic control correction is local only.', 'Three local notification/Finance/Insights corrections remain undeployed; mobile Month readable rows also fail in the served build.'],
];
for (const [before, after] of replacements) source = source.replaceAll(before, after);
fs.writeFileSync(file, source);
