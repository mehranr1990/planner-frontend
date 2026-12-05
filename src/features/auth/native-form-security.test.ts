import fs from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]);
const personal = new Set(['auth', 'personal-services', 'finance', 'tasks', 'goals', 'inbox', 'focus', 'habits', 'brain-dump', 'journal', 'review']);

describe('native submission before hydration (source audit, no credentials or network)', () => {
  it('uses explicit POST on every Personal form and every password-bearing form anywhere', () => {
    const unsafe: string[] = [];
    let inspected = 0;
    for (const file of files('src').filter(f => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))) {
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (n: ts.Node) => {
        if (ts.isJsxElement(n) && n.openingElement.tagName.getText(source) === 'form') {
          const attrs = n.openingElement.attributes.properties;
          const sensitive = /(?:password|recoveryCode|token)/i.test(n.getText(source));
          if (personal.has(file.split('/')[2]) || sensitive) {
            inspected++;
            const method = attrs.find(a => ts.isJsxAttribute(a) && a.name.getText(source) === 'method');
            if (!method || !ts.isJsxAttribute(method) || !method.initializer || !ts.isStringLiteral(method.initializer) || method.initializer.text.toLowerCase() !== 'post') unsafe.push(`${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
            // A submit button can override the form method.
            if (/formMethod\s*=\s*["']get["']/i.test(n.getText(source))) unsafe.push(`${file}:GET override`);
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(source);
    }
    expect(inspected).toBeGreaterThan(30);
    expect(unsafe).toEqual([]);
  });
});
