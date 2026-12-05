import fs from 'node:fs';
const html=fs.readFileSync('test-results/personal-final/viewports/browser-dom.html','utf8');const match=/<pre id="results">([^<]*)<\/pre>/.exec(html);if(!match)throw new Error('Missing browser evidence');const cases=JSON.parse(match[1].replaceAll('&amp;','&'));
fs.writeFileSync('docs/personal-final-evidence/viewports.json',JSON.stringify({kind:'Static browser layout inspection of rendered real components and compiled project CSS; fixture data, no authenticated Backend or automated E2E interactions',cases},null,2)+'\n');
const missing=cases.filter(c=>['day','week','month','agenda'].includes(c.view)&&(!c.timed||!c.allDay));const overflow=cases.filter(c=>c.scrollWidth>c.width);
console.log(JSON.stringify({cases:cases.length,calendarCases:cases.filter(c=>['day','week','month','agenda'].includes(c.view)).length,missingCalendarItems:missing,overflow},null,2));
if(cases.length!==62||missing.length||overflow.length)process.exitCode=1;
