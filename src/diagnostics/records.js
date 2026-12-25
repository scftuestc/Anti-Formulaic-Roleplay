// Keep the open rows and keyboard focus when a new diagnostic arrives.
import { formatLocalLogTime } from '../aiRewrite/logTime.js';
import { safeHtml } from '../ui/html.js';

const lists = new WeakMap();
const tones = {
    info: 'fa-circle-info',
    warn: 'fa-triangle-exclamation blai-diagnostics-warning',
    error: 'fa-circle-exclamation blai-diagnostics-error',
    success: 'fa-circle-check blai-diagnostics-success',
};

function createRow(output, { time, tone, status, title, brief, detail }) {
    const row = output.ownerDocument.createElement('details');
    const stamp = formatLocalLogTime(time);
    const clock = stamp.slice(11, title ? 23 : 19) || '—';
    row.innerHTML = `
        <summary>
            <time title="${safeHtml(stamp)}">${safeHtml(clock)}</time>
            <span class="blai-diagnostics-status"><i class="fas ${tones[tone]}" aria-hidden="true"></i>${status}</span>
            ${title ? `<strong>${safeHtml(title)}</strong>` : ''}
            <span class="blai-diagnostics-brief">${safeHtml(brief)}</span>
            <i class="fas fa-chevron-down" aria-hidden="true"></i>
        </summary>
        <pre tabindex="0"></pre>`;
    row.ontoggle = () => {
        row.querySelector('pre').textContent = row.open ? detail() : '';
    };
    return row;
}

export function renderDiagnosticList(output, records, describe, emptyText) {
    const previous = lists.get(output);
    if (!records.length) {
        lists.delete(output);
        output.textContent = emptyText;
        return;
    }
    if (!previous) output.textContent = '';
    const current = new Map();
    for (const record of records) {
        const row = previous?.get(record) || createRow(output, describe(record));
        current.set(record, row);
    }
    previous?.forEach((row, record) => {
        if (!current.has(record)) row.remove();
    });
    let index = 0;
    for (const row of current.values()) {
        const before = output.children[index++];
        if (row !== before) output.insertBefore(row, before || null);
    }
    lists.set(output, current);
}

export function setDiagnosticCount(documentRef, id, count, actions) {
    const total = documentRef.getElementById(id);
    if (total) total.textContent = String(count);
    for (const action of actions) {
        const button = documentRef.getElementById(action);
        if (button) button.disabled = count === 0;
    }
}
