import fs from 'node:fs';
const file = 'src/features/finance/finance-management.test.tsx';
let source = fs.readFileSync(file, 'utf8');
for (const [before, after] of [
  ['destinationAmount:"9007199254740993",timezone:', 'destinationAmount:"9007199254740993",localDate:"2026-10-13",occurredAt:"2026-10-12T20:30:00.000Z",timezone:'],
  ['amount:"1234",note:capture.text', 'amount:"1234",localDate:"2026-10-13",occurredAt:"2026-10-12T20:30:00.000Z",note:capture.text'],
]) source = source.replace(before, after);
fs.writeFileSync(file, source);
