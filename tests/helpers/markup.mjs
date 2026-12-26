import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const markup = readFileSync(new URL('../../templates/purifier.html', import.meta.url), 'utf8');
export const readStyle = name => readFileSync(new URL('../../styles/' + name + '.css', import.meta.url), 'utf8');

// Only the static purifier template. Attribute order and whitespace are not part of the UI contract.
export function attribute(tag, name) {
    for (const [, key, value] of tag.matchAll(/\s+([\w:-]+)(?:\s*=\s*("[^"]*"|'[^']*'))?/gu)) {
        if (key === name) return value ? value.slice(1, -1) : '';
    }
}

const controls = new Map();
for (const [tag] of markup.matchAll(/<[a-z][\w-]*\b[^>]*>/giu)) {
    const id = attribute(tag, 'id');
    if (!id) continue;
    if (!controls.has(id)) controls.set(id, []);
    controls.get(id).push(tag);
}

export function tagById(id, html = markup) {
    const matches = controls.get(id);
    assert.equal(matches?.length, 1, 'expected one #' + id);
    assert.ok(html.includes(matches[0]), 'missing #' + id + ' in section');
    return matches[0];
}

export function assertControl(id, type, attributes, html) {
    const tag = tagById(id, html);
    assert.equal(tag.match(/^<([\w-]+)/u)[1], type, id);
    for (const [name, value] of Object.entries(attributes)) {
        assert.equal(attribute(tag, name), value, id + ' ' + name);
    }
    return tag;
}

// For controls whose contents cannot contain another tag of the same type.
export function contents(tag) {
    const start = markup.indexOf(tag) + tag.length;
    const end = markup.indexOf('</' + tag.match(/^<([\w-]+)/u)[1] + '>', start);
    assert.ok(end >= start, 'missing closing tag for ' + tag);
    return markup.slice(start, end);
}

export function page(name) {
    const panel = markup.split(/(?=<section\b[^>]*\sdata-page=|<nav\b[^>]*class="bottom-nav")/u)
        .find(html => html.startsWith('<section') && attribute(html.slice(0, html.indexOf('>')), 'data-page') === name);
    assert.ok(panel, 'missing page ' + name);
    return panel;
}
