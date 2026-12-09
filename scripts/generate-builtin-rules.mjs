// Regenerates the browser-safe built-in rule data from the canonical JSON preset.
// Run: node scripts/generate-builtin-rules.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = new URL('../rule set/Default rule set.json', import.meta.url);
const target = new URL('../src/presets/builtinRules.js', import.meta.url);
const data = JSON.parse(readFileSync(source, 'utf8'));

const output = [
    '// Generated from rule set/Default rule set.json by scripts/generate-builtin-rules.mjs.',
    '// Do not edit by hand; update the JSON and rerun the generator.',
    '',
    `export const builtinDefaultRules = ${JSON.stringify(data.rules, null, 2)};`,
    '',
    `export const builtinDefaultAiRewrite = ${JSON.stringify(data.aiRewrite, null, 2)};`,
    '',
].join('\n');

writeFileSync(target, output, 'utf8');
console.log(`Wrote ${fileURLToPath(target)} (${data.rules.length} groups, ${Buffer.byteLength(output)} bytes)`);
