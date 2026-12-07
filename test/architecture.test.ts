import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function collectTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(full));
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      files.push(full);
    }
  }
  return files;
}

describe('Architecture invariant: No-OOP pure structs & functions', () => {
  it('contains zero class declarations in src/engine, src/dsl, and src/store', () => {
    const root = path.resolve(__dirname, '..');
    const targetDirs = [
      path.join(root, 'src', 'engine'),
      path.join(root, 'src', 'dsl'),
      path.join(root, 'src', 'store'),
    ];
    const files = targetDirs.flatMap(collectTsFiles);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    const classDeclRegex = /(^|\s)(export\s+)?(abstract\s+)?class\s+[A-Za-z_]/m;

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (classDeclRegex.test(content)) {
        violations.push(path.relative(root, file));
      }
    }

    expect(violations).toEqual([]);
  });
});
