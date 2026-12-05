import fs from 'node:fs';
const o=JSON.parse(fs.readFileSync('frontend-handoff/openapi.json','utf8'));
const codes=o.paths['/api/v1/finance/accounts'].post.requestBody.content['application/json'].schema.properties.currency.enum;
fs.writeFileSync('src/features/finance/currency-codes.ts',`// Generated from the approved Finance account contract.\nexport const CURRENCY_CODES = ${JSON.stringify(codes)} as const;\n`);
