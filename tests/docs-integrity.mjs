import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = path.join(root, 'docs');
const requiredDocs = [
    'README.md',
    'architecture.md',
    'development.md',
    'testing.md',
    'pitfalls.md',
    'history.md',
    'decisions.md',
];
const manualDocs = ['README.md', 'architecture.md', 'development.md', 'testing.md', 'pitfalls.md'];
const recordDocs = ['history.md', 'decisions.md'];

function read(relativePath) {
    return readFileSync(path.join(root, relativePath), 'utf8');
}

function readDoc(name) {
    return read(`docs/${name}`);
}

function relativeLinks(markdown) {
    const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
    const withoutInlineCode = withoutFences.replace(/`[^`\n]*`/g, '');
    return [...withoutInlineCode.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
        .map((match) => match[1])
        .filter((target) => !target.startsWith('#')
            && !target.startsWith('http://')
            && !target.startsWith('https://')
            && !target.startsWith('mailto:'));
}

test('the documentation set exists and is indexed', () => {
    for (const name of requiredDocs) {
        const filePath = path.join(docsDir, name);
        assert.equal(existsSync(filePath), true, `missing docs/${name}`);
        assert.ok(statSync(filePath).size > 0, `docs/${name} must not be empty`);
    }
    assert.equal(existsSync(path.join(root, 'AGENTS.md')), true, 'missing AGENTS.md');
    assert.ok(statSync(path.join(root, 'AGENTS.md')).size > 0, 'AGENTS.md must not be empty');

    const actualDocs = readdirSync(docsDir).filter((name) => name.endsWith('.md')).sort();
    assert.deepEqual(actualDocs, [...requiredDocs].sort(), 'docs/ contains an unindexed Markdown file');

    const index = readDoc('README.md');
    for (const name of requiredDocs.filter((item) => item !== 'README.md')) {
        assert.match(index, new RegExp(`\\]\\(${name.replace('.', '\\.')}\\)`), `docs/README.md must link ${name}`);
    }
    assert.match(index, /\]\(\.\.\/AGENTS\.md\)/u, 'docs/README.md must link the root agent entry');
});

test('current manuals and append-only records carry required metadata', () => {
    for (const name of manualDocs) {
        const content = readDoc(name);
        assert.match(content, /^> 类型：/m, `docs/${name} is missing 类型 metadata`);
        assert.match(content, /状态：current/u, `docs/${name} must be current`);
        assert.match(content, /最后核对：\d{4}-\d{2}-\d{2}/u, `docs/${name} is missing 最后核对`);
    }
    for (const name of recordDocs) {
        const content = readDoc(name);
        assert.match(content, /^> 类型：记录/m, `docs/${name} is missing 类型 metadata`);
        assert.match(content, /状态：append-only/u, `docs/${name} must be append-only`);
        assert.match(content, /最后核对：\d{4}-\d{2}-\d{2}/u, `docs/${name} is missing 最后核对`);
    }
});

test('documentation links resolve and do not leak local absolute paths', () => {
    const files = [
        'AGENTS.md',
        'README.md',
        'tests/README.md',
        ...requiredDocs.map((name) => `docs/${name}`),
    ];
    for (const relativeFile of files) {
        const absoluteFile = path.join(root, relativeFile);
        const content = readFileSync(absoluteFile, 'utf8');
        for (const target of relativeLinks(content)) {
            const targetPath = decodeURIComponent(target.split('#')[0].split('?')[0]);
            if (!targetPath) continue;
            const resolved = path.resolve(path.dirname(absoluteFile), targetPath);
            assert.equal(existsSync(resolved), true, `${relativeFile} links to missing ${target}`);
        }
        assert.doesNotMatch(content, /(^|[\s(])([A-Za-z]):[\\/]/m, `${relativeFile} contains a local drive path`);
    }
});

test('agent entry and existing READMEs expose the documentation entry points', () => {
    const agents = read('AGENTS.md');
    for (const target of ['docs/README.md', 'docs/architecture.md', 'docs/pitfalls.md']) {
        assert.ok(agents.includes(target), `AGENTS.md must reference ${target}`);
    }
    assert.match(read('README.md'), /docs\/README\.md/u, 'README.md must link docs/README.md');
    assert.match(read('tests/README.md'), /\.\.\/docs\/testing\.md/u, 'tests/README.md must link docs/testing.md');
});
