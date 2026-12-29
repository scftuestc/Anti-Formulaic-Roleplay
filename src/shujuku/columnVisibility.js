// Shared by realtime exports and offline replay. No database or host access.
import { matchesHeader, normalizeSqlStructure, parseDdlColumnInfos } from './deepClean/ddl.js';

function canonicalName(value) {
    return String(value ?? '').trim().toLowerCase();
}

// null means that the hidden columns cannot be located safely.
export function resolveHiddenColumnIndexes(sheet, metadata) {
    const raw = sheet.sourceData?.hiddenPhysicalColumns;
    if (raw !== undefined && !Array.isArray(raw)) return null;
    const names = (raw || []).map(canonicalName).filter(Boolean);
    const hidden = new Set(names);
    if (hidden.size !== names.length || hidden.has('row_id')) return null;
    const indexes = new Set();
    if (!hidden.size) return indexes;

    const headers = sheet.content[0].map(canonicalName);
    // Replay has SQLite's verified insert plan. Realtime has only the exported
    // headers and optional DDL, including display labels in column comments.
    const columns = metadata ? metadata.schema : parseDdlColumnInfos(normalizeSqlStructure(sheet.sourceData?.ddl || ''));
    const physical = columns.map(column => canonicalName(metadata ? column.name : column.sqlName));
    const known = new Set(physical.length === headers.length ? physical : physical.concat(headers));
    if (names.some(name => !known.has(name))) return null;

    headers.forEach((header, index) => {
        if (hidden.has(header) || hidden.has(physical[index])) indexes.add(index);
    });
    if (metadata) {
        for (const { column, sourceIndex } of metadata.insertPlan) {
            if (hidden.has(canonicalName(column.name))) indexes.add(sourceIndex);
        }
    } else {
        columns.forEach((column, index) => {
            if (!hidden.has(physical[index])) return;
            const label = canonicalName(column.comment);
            headers.forEach((header, slot) => {
                if (matchesHeader(physical[index], label, header)) indexes.add(slot);
            });
        });
    }
    return indexes;
}
