import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { isLukerHost, getHostRuntimeLabel } from '../src/integrations/luker.js';
import { getAiRewriteTransport } from '../src/aiRewrite/generation.js';
import { snapshotAiCommunicationRequest } from '../src/aiRewrite/communicationMonitor.js';
import { applySavedChatIntegrity } from '../src/deepClean/apply/chat.js';
import { installGlobals } from './helpers/globals.mjs';

test('Luker detection uses the host global without changing other hosts', t => {
    t.after(installGlobals({ Luker: undefined }));
    assert.equal(isLukerHost(), false);
    assert.equal(getHostRuntimeLabel(), 'SillyTavern Web');
    globalThis.Luker = { getContext() {} };
    assert.equal(isLukerHost(), true);
    assert.equal(getHostRuntimeLabel(), 'Luker');
});

test('Luker and rule-routed hosts use the native proxy; plain SillyTavern keeps TavernHelper', t => {
    t.after(installGlobals({ Luker: undefined, CultivationRuleRouter: undefined }));
    assert.equal(getAiRewriteTransport(), 'tavern-helper-custom-api');
    globalThis.Luker = { getContext() {} };
    assert.equal(getAiRewriteTransport(), 'sillytavern-chat-completions-proxy');
    delete globalThis.Luker;
    globalThis.CultivationRuleRouter = {};
    assert.equal(getAiRewriteTransport(), 'sillytavern-chat-completions-proxy');
});

test('communication snapshots redact API keys and custom request headers', () => {
    const snapshot = snapshotAiCommunicationRequest({
        custom_api: { key: 'fixture-key', model: 'fixture-model' },
        custom_include_headers: JSON.stringify({ Authorization: 'Bearer fixture-key', 'X-Secret': 'fixture-key' }),
        ordered_prompts: [{ role: 'user', content: 'Neutral fixture' }],
    });
    assert.doesNotMatch(snapshot, /fixture-key/u);
    assert.match(snapshot, /\[REDACTED\]/u);
    assert.match(snapshot, /fixture-model/u);
});

test('saved chat integrity updates only the matching live character chat', () => {
    const context = {
        characters: [{ avatar: 'fixture.png' }],
        characterId: 0,
        chatId: 'fixture-chat',
        chat: [],
        chatMetadata: { integrity: 'old' },
    };
    assert.equal(applySavedChatIntegrity(context, 'fixture.png', 'fixture-chat', { ok: true, integrity: 'new' }), true);
    assert.equal(context.chatMetadata.integrity, 'new');
    assert.equal(applySavedChatIntegrity(context, 'other.png', 'fixture-chat', { ok: true, integrity: 'changed' }), false);
    assert.equal(context.chatMetadata.integrity, 'new');
    assert.equal(applySavedChatIntegrity(context, 'fixture.png', 'fixture-chat', { ok: false, integrity: 'rejected' }), false);
    assert.equal(context.chatMetadata.integrity, 'new');
});

test('TauriTavern adaptation is fully removed', () => {
    assert.equal(existsSync(new URL('../src/integrations/tauriTavern.js', import.meta.url)), false);
    for (const path of ['../index.js', '../src/aiRewrite/generation.js', '../src/chat/display.js', '../src/chat/persistence.js', '../src/diagnostics/view.js', '../README.md']) {
        const source = readFileSync(new URL(path, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /TauriTavern|__TAURITAVERN__|data-tt-mobile-surface/u, path);
    }
});
