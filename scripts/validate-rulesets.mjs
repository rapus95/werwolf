import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileRulesets } from '../src/dsl/compileRulesets.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesetsDir = path.resolve(__dirname, '..', 'src', 'rulesets');

function collectWerwolfFiles(dir, base = dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectWerwolfFiles(full, base));
    } else if (entry.isFile() && entry.name.endsWith('.werwolf')) {
      results.push({
        file: path.relative(base, full).replace(/\\/g, '/'),
        source: fs.readFileSync(full, 'utf8'),
      });
    }
  }
  return results.sort((a, b) => {
    const rank = (f) => (f === 'core.werwolf' ? 0 : f === 'hausregeln.werwolf' ? 2 : 1);
    return rank(a.file) - rank(b.file) || a.file.localeCompare(b.file);
  });
}

const sources = collectWerwolfFiles(rulesetsDir);
const program = compileRulesets(sources);

console.log(
  `Validated ${sources.length} rulesets (${Object.keys(program.factions).length} factions): ${Object.keys(program.types).length} types, ` +
    `${Object.keys(program.roles).length} roles, ${program.rules.length} rules.`,
);

if (program.errors.length > 0) {
  console.error('\nDSL Errors:');
  for (const err of program.errors) {
    console.error(`  [${err.file}:${err.line}:${err.col}] ${err.message}`);
  }
}

if (program.ambiguities.length > 0) {
  console.error('\nDispatch Ambiguities:');
  for (const amb of program.ambiguities) {
    console.error(`  ${amb.message}`);
  }
}

if (program.errors.length > 0 || program.ambiguities.length > 0) {
  process.exit(1);
}

console.log('OK: 0 DSL errors, 0 dispatch ambiguities.');
