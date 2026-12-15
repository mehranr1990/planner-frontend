import fs from 'node:fs';
const roots = ['auth', 'personal-services', 'finance', 'tasks', 'goals', 'inbox', 'focus', 'habits', 'brain-dump', 'journal', 'review'];
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]);
for (const file of roots.flatMap(root => files(`src/features/${root}`)).filter(f => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))) {
  const old = fs.readFileSync(file, 'utf8');
  const next = old.replace(/<form\b(?![^>]*\bmethod=)/g, '<form method="post"');
  if (next !== old) fs.writeFileSync(file, next);
}
