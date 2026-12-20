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
const testFiles = readdirSync(path.join(root, 'tests')).filter((name) => name.endsWith('.mjs')).sort();

function read(relativePath) {
    return readFileSync(path.join(root, relativePath), 'utf8');
}

function readDoc(name) {
    return read(`docs/${name}`);
}

function tableCells(row) {
    return row.trim().replace(/^\||\|$/gu, '').split(/(?<!\\)\|/u);
}

function relativeLinks(markdown) {
    const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
    const withoutInlineCode = withoutFences.replace(/`[^`\n]*`/g, '');
    return [...withoutInlineCode.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
        .map((match) => match[1])
        .filter((target) => !target.startsWith('http://')
            && !target.startsWith('https://')
            && !target.startsWith('mailto:'));
}

function githubHeadingAnchor(heading) {
    return heading
        .trim()
        .toLowerCase()
        .replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/gu, '')
        .replace(/\s+/g, '-');
}

function headingAnchors(markdown) {
    const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
    const anchors = new Set([...withoutFences.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)]
        .map((match) => githubHeadingAnchor(match[1])));
    // Standalone named anchors preserve links from append-only records after a heading is renamed.
    for (const [, name] of withoutFences.matchAll(/^<a name="([^"\s]+)"><\/a>$/gm)) anchors.add(name);
    return anchors;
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
            const [rawTarget, fragment] = target.split('#');
            const targetPath = decodeURIComponent(rawTarget.split('?')[0]);
            const resolved = targetPath ? path.resolve(path.dirname(absoluteFile), targetPath) : absoluteFile;
            if (targetPath) {
                assert.equal(existsSync(resolved), true, `${relativeFile} links to missing ${target}`);
            }
            if (fragment && (resolved.endsWith('.md') || resolved.endsWith('.markdown'))) {
                const targetContent = targetPath ? readFileSync(resolved, 'utf8') : content;
                assert.ok(
                    headingAnchors(targetContent).has(decodeURIComponent(fragment)),
                    `${relativeFile} links to missing heading ${target}`,
                );
            }
        }
        assert.doesNotMatch(content, /(^|[\s(])([A-Za-z]):[\\/]/m, `${relativeFile} contains a local drive path`);
    }
});

test('manual tables keep the same column count, including pipes in inline code', () => {
    for (const name of manualDocs) {
        let columns;
        for (const line of readDoc(name).replace(/```[\s\S]*?```/g, '').split('\n')) {
            if (!line.startsWith('|')) {
                columns = undefined;
                continue;
            }
            const count = tableCells(line).length;
            columns ??= count;
            assert.equal(count, columns, `docs/${name} has an inconsistent table row: ${line}`);
        }
    }
});

test('module ownership tables point to existing sources and name identifiers found there', () => {
    const section = readDoc('architecture.md').split('## 模块所有权')[1].split('\n## ')[0];
    const rows = section.split('\n').filter((line) => line.startsWith('| `'));
    assert.ok(rows.length, 'missing module ownership rows');
    for (const row of rows) {
        const [paths, , entries] = tableCells(row);
        const files = Array.from(paths.matchAll(/`([^`]+)`/g), ([, file]) => file);
        const directory = path.dirname(files[0]);
        if (files[0].endsWith('/*')) {
            assert.ok(statSync(path.join(root, directory)).isDirectory(), paths);
            continue;
        }
        const source = files.map((file) => read(file.includes('/') ? file : path.join(directory, file))).join('\n');
        for (const [, name] of entries.matchAll(/`(\w+)`/g)) {
            assert.match(source, new RegExp(`\\b${name}\\b`), `${paths} missing identifier ${name}`);
        }
    }
});

test('the testing manual lists each default test file once', () => {
    const catalog = readDoc('testing.md').split('## 测试分类')[1].split('\n## ')[0];
    const links = relativeLinks(catalog).filter((target) => /^\.\.\/tests\/[^/]+\.mjs$/u.test(target));
    assert.deepEqual(links.sort(), testFiles.map((name) => `../tests/${name}`));
});

test('agent entry and existing READMEs expose the documentation entry points', () => {
    const agents = read('AGENTS.md');
    assert.ok(
        agents.includes('docs/README.md#任务路由'),
        'AGENTS.md must route through the task index instead of a full reading list',
    );
    assert.doesNotMatch(agents, /按顺序阅读/u, 'AGENTS.md must not impose a full-document reading chain');
    assert.match(read('README.md'), /docs\/README\.md/u, 'README.md must link docs/README.md');
    assert.match(read('tests/README.md'), /\.\.\/docs\/testing\.md/u, 'tests/README.md must link docs/testing.md');
});

test('task routing exposes section-level paths and stable lookup indexes', () => {
    const index = readDoc('README.md').split('## 任务路由')[1].split('\n## ')[0];
    const architecture = readDoc('architecture.md');
    const pitfalls = readDoc('pitfalls.md');

    for (const target of [
        'architecture.md#修改导航',
        'testing.md#测试分类',
        'testing.md#新增测试规范',
        'development.md#分支模型',
        'development.md#提交规范',
        'pitfalls.md#陷阱索引',
        'decisions.md#决策索引',
        'history.md#总体时间线',
    ]) {
        assert.ok(index.includes(target), `task routing must reference ${target}`);
    }
    assert.match(index, /普通修复不读历史和决策全文/u, 'cold records must stay out of routine reading');

    const navigation = architecture.split('## 修改导航')[1].split('\n## ')[0];
    for (const row of navigation.split('\n').filter((line) => line.startsWith('|'))) {
        const tests = tableCells(row).at(-1);
        for (const [, name] of tests.matchAll(/`([\w-]+\*?)`/g)) {
            const found = name.endsWith('*')
                ? testFiles.some((file) => file.startsWith(name.slice(0, -1)))
                : testFiles.includes(`${name}.mjs`);
            assert.ok(found, `architecture navigation references missing test: ${name}`);
        }
    }
    for (const reference of navigation.matchAll(/\bP-(\d{2})\b/g)) {
        assert.match(pitfalls, new RegExp(`^## P-${reference[1]}\\b`, 'm'), `missing P-${reference[1]}`);
    }
    for (const reference of architecture.matchAll(/\bC-(\d{2})\b/g)) {
        assert.match(architecture, new RegExp(`\\| C-${reference[1]} \\|`), `missing C-${reference[1]}`);
    }
    const indexEntry = pitfalls.split('## 陷阱索引')[1].split('\n## ')[0];
    const pitfallsBody = pitfalls.split('## 陷阱索引')[1];
    for (const match of pitfallsBody.matchAll(/^## P-(\d{2})\b/gm)) {
        const reference = `P-${match[1]}`;
        assert.ok(indexEntry.includes(reference), `pitfall index is missing ${reference}`);
    }
});
