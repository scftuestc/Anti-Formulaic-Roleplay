// Owns replay-local sheet identity and key redirects. Never chooses a template winner for ambiguous history.
import { canonicalizeDisplayName } from './sqlRuntime.js';

function aliases(sheet) {
    const values = sheet.sourceData?.tableAliases;
    return Array.isArray(values) ? values : [];
}

function identities(sheet) {
    const name = canonicalizeDisplayName(sheet.name);
    const uid = canonicalizeDisplayName(sheet.uid);
    const names = new Set(name ? [name] : []);
    for (const alias of aliases(sheet)) {
        const value = canonicalizeDisplayName(alias);
        if (value && !value.startsWith('sheet_') && value !== uid) names.add(value);
    }
    return names;
}

function ambiguousIdentity() {
    return new Error('Deep Clean Shujuku 历史表身份不明确，请先在 Shujuku 中核对表名和别名。');
}

export function assertDistinctSheetIdentities(state, redirects, hiding) {
    const owners = new Map();
    for (const [key, sheet] of Object.entries(state)) {
        if (!key.startsWith('sheet_')) continue;
        if (redirects?.has(key)) throw ambiguousIdentity();
        for (const name of identities(sheet)) {
            const owner = owners.get(name);
            // A hide can remove a whole group without knowing which key the host template prefers.
            if (owner && (!hiding || hiding.has(owner) !== hiding.has(key))) throw ambiguousIdentity();
            owners.set(name, key);
        }
    }
}

export function resolveReplaySheetKey(redirects, key) {
    while (redirects.has(key)) {
        key = redirects.get(key);
        if (key === null) throw ambiguousIdentity();
    }
    return key;
}

export function resolveSnapshotKeys(state, redirects, requestedKey, sheet, hide = false) {
    const key = resolveReplaySheetKey(redirects, requestedKey);
    const names = identities(sheet);
    const matches = new Set(Object.keys(state).filter(candidate => candidate.startsWith('sheet_')
        && (candidate === key || [...identities(state[candidate])].some(name => names.has(name)))));
    assertDistinctSheetIdentities(state, redirects, hide ? matches : null);
    if (matches.size === 0) matches.add(key);
    if (matches.size > 1) {
        if (!hide) throw ambiguousIdentity();
        // No canonical key can be inferred for a subsequent reveal or operation.
        for (const match of matches) redirects.set(match, null);
        redirects.set(key, null);
    } else {
        const [match] = matches;
        if (match !== key) redirects.set(key, match);
    }
    return matches;
}

export function retainSheetAliases(sheet, requestedKey, targetKey, previous) {
    const names = new Set(aliases(sheet));
    if (previous) {
        sheet.uid = previous.uid;
        if (previous.name && previous.name !== sheet.name) names.add(previous.name);
        for (const alias of aliases(previous)) names.add(alias);
    }
    if (requestedKey !== targetKey) names.add(requestedKey);
    if (names.size) sheet.sourceData = { ...sheet.sourceData, tableAliases: [...names] };
}
