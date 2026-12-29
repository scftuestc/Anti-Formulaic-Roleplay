import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = path.join(root, 'docs');
const manualDocs = ['README.md', 'architecture.md', 'development.md', 'testing.md', 'pitfalls.md'];
const recordDocs = ['history.md', 'decisions.md'];
const requiredDocs = [...manualDocs, ...recordDocs];
const testFiles = readdirSync(path.join(root, 'tests')).filter((name) => name.endsWith('.mjs')).sort();

function read(relativePath) {
    return readFileSync(path.join(root, relativePath), 'utf8');
}

function readDoc(name) {
    return read(`docs/${name}`);
}

function section(markdown, title) {
    const parts = markdown.replaceAll('\r\n', '\n').split(`\n## ${title}\n`);
    assert.equal(parts.length, 2, `expected one section: ${title}`);
    return parts[1].split('\n## ')[0];
}

function tableCells(row) {
    return row.trim().replace(/^\||\|$/gu, '').split(/(?<!\\)\|/u);
}

function relativeLinks(markdown) {
    const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
    const withoutInlineCode = withoutFences.replace(/`[^`\n]*`/g, '');
    const links = [...withoutInlineCode.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
        .map((match) => match[1]);
    const html = /<(?:a\b[^>]*?\shref|img\b[^>]*?\ssrc)\s*=\s*(["'])(.*?)\1/gi;
    for (const [, , target] of withoutInlineCode.matchAll(html)) links.push(target);
    return links.filter((target) => !/^(?:https?:\/\/|\/\/|mailto:)/i.test(target));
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

test('link checks include local HTML images and navigation but ignore examples and external links', () => {
    const markdown = [
        '[手册](docs/README.md)',
        '<img width="80" src="images/logo.png">',
        "<a href='#快速开始'>开始</a>",
        '<a href="https://example.org/">外部</a>',
        '<img data-src="lazy.png">',
        '`<img src="example.png">`',
        '```html\n<a href="#example">示例</a>\n```',
    ].join('\n');
    assert.deepEqual(relativeLinks(markdown), ['docs/README.md', 'images/logo.png', '#快速开始']);
});

test('documentation links resolve and do not leak local absolute paths', () => {
    const anchorsByFile = new Map();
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
                if (!anchorsByFile.has(resolved)) {
                    anchorsByFile.set(resolved, headingAnchors(targetPath ? readFileSync(resolved, 'utf8') : content));
                }
                assert.ok(
                    anchorsByFile.get(resolved).has(decodeURIComponent(fragment)),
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

function declaresEntry(source, name) {
    const declaration = new RegExp(String.raw`^[ \t]*(?:export\s+(?:default\s+)?)?(?:(?:async\s+)?function\*?|class|const|let|var)\s+${name}\b`, 'm');
    const method = new RegExp(String.raw`^[ \t]*(?:(?:static|async|get|set)\s+)*${name}\s*\([^;\n]*\)\s*\{`, 'm');
    return declaration.test(source) || method.test(source);
}

test('owner checks distinguish declarations and methods from imports and calls', () => {
    assert.equal(declaresEntry("import { build } from './request.js';\nbuild();", 'build'), false);
    assert.equal(declaresEntry('export async function build() {}', 'build'), true);
    assert.equal(declaresEntry('export const build = () => {};', 'build'), true);
    assert.equal(declaresEntry('    build({ id } = {}) {', 'build'), true);
});

// The first path is repo-relative. Bare filenames inherit the last directory in this cell.
function filesInCell(cell) {
    let directory = '.';
    return Array.from(cell.matchAll(/`([^`]+\.(?:m?js|css))`/g), ([, file]) => {
        if (file.includes('/')) directory = path.posix.dirname(file);
        return path.posix.join(directory, path.posix.basename(file));
    });
}

test('module ownership lists each source once and names declared entries', () => {
    const owners = section(readDoc('architecture.md'), '模块所有权');
    const rows = owners.split('\n').filter((line) => line.startsWith('| `'));
    const owned = new Set();
    for (const row of rows) {
        const [paths, , entries] = tableCells(row);
        const files = filesInCell(paths);
        assert.ok(files.length, `missing sources for ${paths}`);
        for (const file of files) {
            assert.ok(!owned.has(file), `duplicate owner for ${file}`);
            owned.add(file);
        }
        const source = files.map(read).join('\n');
        for (const [, name] of entries.matchAll(/`(\w+)`/g)) {
            assert.ok(declaresEntry(source, name), `${paths} missing declaration for ${name}`);
        }
    }
    const sources = readdirSync(path.join(root, 'src'), { recursive: true })
        .filter((name) => name.endsWith('.js'))
        .map((name) => `src/${name.replaceAll('\\', '/')}`);
    assert.deepEqual([...owned].sort(), ['index.js', ...sources].sort(), 'check module ownership against index.js and src/');
});

test('the testing manual indexes default tests and shared helpers separately', () => {
    const manual = readDoc('testing.md');
    const catalog = section(manual, '测试分类');
    const links = relativeLinks(catalog).filter((target) => /^\.\.\/tests\/[^/]+\.mjs$/u.test(target));
    assert.deepEqual(links.sort(), testFiles.map((name) => `../tests/${name}`));
    const helpers = readdirSync(path.join(root, 'tests/helpers')).filter((name) => name.endsWith('.mjs'));
    const linked = new Set(relativeLinks(section(manual, '新增测试规范')));
    for (const name of helpers) assert.ok(linked.has(`../tests/helpers/${name}`), `missing helper: ${name}`);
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
    const index = section(readDoc('README.md'), '任务路由');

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

    const architecture = readDoc('architecture.md');
    const pitfalls = readDoc('pitfalls.md');
    const manuals = manualDocs.map(readDoc).join('\n');
    const indexEntry = section(pitfalls, '陷阱索引');
    const contracts = section(architecture, '不可破坏的领域契约');
    const pitfallIds = [...new Set(manuals.match(/\bP-\d{2}\b/g))].sort();
    const contractIds = [...new Set(manuals.match(/\bC-\d{2}\b/g))].sort();
    const tableIds = (table) => [...table.matchAll(/^\| ([CP]-\d{2}) \|/gm)].map((m) => m[1]).sort();
    assert.deepEqual(tableIds(indexEntry), pitfallIds, 'missing or duplicate pitfall index entry');
    assert.deepEqual(tableIds(contracts), contractIds, 'missing or duplicate contract');
    assert.deepEqual([...pitfalls.matchAll(/^## (P-\d{2})\b/gm)].map((m) => m[1]).sort(), pitfallIds);
});

function checkReferences(table, fileColumn) {
    const rows = table.split('\n').filter((line) => line.startsWith('| ')).slice(1);
    assert.ok(rows.length, 'missing reference rows');
    for (const row of rows) {
        const cells = tableCells(row);
        for (const file of filesInCell(fileColumn === undefined ? '' : cells[fileColumn])) {
            assert.ok(existsSync(path.join(root, file)), `missing navigation target ${file} in ${row}`);
        }
        for (const [, name] of cells.at(-1).matchAll(/`([^`]+)`/g)) {
            const found = name.endsWith('*')
                ? testFiles.some((file) => file.startsWith(name.slice(0, -1)))
                : testFiles.includes(`${name}.mjs`);
            assert.ok(found, `manual navigation references missing test: ${name}`);
        }
    }
}

test('navigation, contracts and pitfalls reference existing files and regression tests', () => {
    const architecture = readDoc('architecture.md');
    checkReferences(section(architecture, '修改导航'), 1);
    checkReferences(section(architecture, '不可破坏的领域契约'), 2);
    checkReferences(section(readDoc('pitfalls.md'), '陷阱索引'));
});
