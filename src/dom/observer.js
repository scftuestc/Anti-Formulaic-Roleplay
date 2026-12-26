/** Owns host DOM observation, Diff-button projection, and chat-input rewriting. Finalized message text is not mutated here. */
import { streamingRuntimeState } from '../host/streamingState.js';
import { applyScopedReplacementsWithTrackedRanges, buildProcessors } from '../rules/engine.js';
import { isAllowedChatInputElement } from './protection.js';
import { syncPersonaDescriptionProtectionControl } from '../ui/personaProtection.js';
import { resolveMessageIndexFromDomNode } from './message.js';
import { isPlacementClassMutation, shouldDeferDiffNodeProjection } from '../diff/bottomEntryPlacement.js';

const subtreeChanges = { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] };

function containsMatch(nodes, selector) {
    for (const node of nodes) {
        if (node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))) return true;
    }
    return false;
}

function collectDiffButtonIndices(mutations) {
    const indices = new Set();
    const addMessage = node => {
        const index = resolveMessageIndexFromDomNode(node);
        if (index >= 0) indices.add(index);
    };
    const placementOnly = shouldDeferDiffNodeProjection();
    for (const { target, addedNodes = [], removedNodes = [], type } of mutations) {
        const owner = target.closest?.('.mes');
        if (owner) {
            if (isPlacementClassMutation({ target, type })) addMessage(owner);
            if (placementOnly) continue;
            if (target.closest('.mes_text, .mes_reasoning')) continue;
            // The host may replace a toolbar, its contents or the swipe block independently.
            const rebuilt = target.closest('.mes_buttons')
                ? Array.from(addedNodes).some(node => node.nodeType === 1 && !node.matches('.blai-diff-btn'))
                : containsMatch(addedNodes, '.mes_buttons, .swipeRightBlock');
            if (rebuilt || containsMatch(removedNodes, '.blai-diff-btn')) addMessage(owner);
            continue;
        }
        if (placementOnly) continue;
        for (const node of addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.matches?.('.mes')) addMessage(node);
            else node.querySelectorAll?.('.mes').forEach(addMessage);
        }
    }
    return indices;
}

function rewriteChatInput(field) {
    if (!isAllowedChatInputElement(field) || !buildProcessors().length) return;
    const { value, selectionStart: start, selectionEnd: end, selectionDirection } = field;
    // Track the characters just inside the selection. Empty ranges at scope
    // boundaries are excluded by the engine, and a selection can span scopes.
    const anchors = [];
    if (start < end) anchors.push({ start, end: start + 1 });
    if (end > 0) anchors.push({ start: end - 1, end });
    const { text, ranges } = applyScopedReplacementsWithTrackedRanges(value, anchors);
    if (value === text) return;
    const nextEnd = ranges.at(-1)?.end ?? 0;
    field.value = text;
    field.setSelectionRange(start === end ? nextEnd : ranges[0].start, nextEnd, selectionDirection);
}

function observeChatInput() {
    const compositions = new WeakMap();
    document.addEventListener('compositionstart', ({ target }) => {
        if (isAllowedChatInputElement(target)) compositions.set(target, { active: true, initial: target.value });
    }, true);
    document.addEventListener('blur', ({ target }) => {
        if (compositions.get(target)?.active) compositions.delete(target);
    }, true);
    document.addEventListener('input', ({ target, isComposing }) => {
        if (isComposing || compositions.get(target)?.active) return;
        compositions.delete(target);
        rewriteChatInput(target);
    }, true);
    document.addEventListener('compositionend', ({ target }) => {
        const session = compositions.get(target);
        if (!session) return;
        session.active = false;
        const committed = target.value;
        // Some IMEs send one last input after compositionend. Only fill in if it never arrives.
        setTimeout(() => {
            if (compositions.get(target) !== session) return;
            compositions.delete(target);
            if (target.isConnected && target.value === committed && committed !== session.initial) rewriteChatInput(target);
        }, 0);
    }, true);
}

export function initDomObserver({ injectDiffButtons }) {
    function project(mutations) {
        const indices = collectDiffButtonIndices(mutations);
        if (indices.size) injectDiffButtons([...indices]);
    }

    const chatObserver = new MutationObserver(project);
    const shadowObserver = new MutationObserver(project);
    const personaObserver = new MutationObserver(mutations => {
        const needsControl = mutations.some(({ addedNodes, removedNodes }) =>
            containsMatch(addedNodes, '[data-for="persona_description"], #persona_description, [name="persona_description"]')
            || containsMatch(removedNodes, '.blai-persona-description-protect-toggle'));
        if (needsControl) syncPersonaDescriptionProtectionControl();
    });

    let chat, drawer, theater, shadowHost, shadowTimer;
    function connectShadow() {
        // attachShadow does not fire a childList mutation. Probe only the waiting host.
        const root = shadowHost.shadowRoot;
        if (!root) {
            shadowTimer = setTimeout(connectShadow, 800);
            return;
        }
        shadowObserver.observe(root, subtreeChanges);
        project([{ target: root, addedNodes: root.children }]);
    }
    function syncShadowHost() {
        const next = theater?.querySelector('.t-shadow-host');
        if (next === shadowHost) return;
        clearTimeout(shadowTimer);
        shadowObserver.disconnect();
        shadowHost = next;
        if (shadowHost) connectShadow();
    }

    const theaterObserver = new MutationObserver(syncShadowHost);
    const mounts = new MutationObserver(syncMounts);
    function syncMounts() {
        const nextChat = document.getElementById('chat');
        const nextDrawer = document.getElementById('persona-management-button');
        const nextTheater = document.getElementById('t-output-content');
        if (nextChat !== chat) {
            chatObserver.disconnect();
            if (nextChat) {
                chatObserver.observe(nextChat, subtreeChanges);
                if (chat !== undefined) project([{ target: nextChat, addedNodes: nextChat.children }]);
            }
            chat = nextChat;
        }
        if (nextDrawer !== drawer) {
            personaObserver.disconnect();
            drawer = nextDrawer;
            if (drawer) personaObserver.observe(drawer, subtreeChanges);
            syncPersonaDescriptionProtectionControl();
        }
        if (nextTheater !== theater) {
            theaterObserver.disconnect();
            theater = nextTheater;
            if (theater) theaterObserver.observe(theater, subtreeChanges);
            syncShadowHost();
        }

        // Watch only direct child changes at mount points, never the entire body subtree.
        mounts.disconnect();
        for (const parent of [document.body, document.getElementById('sheld'), document.getElementById('top-settings-holder'), theater?.parentElement]) {
            if (parent) mounts.observe(parent, { childList: true });
        }
    }
    syncMounts();
    window.addEventListener('beforeunload', () => {
        clearTimeout(shadowTimer);
        for (const observer of [mounts, chatObserver, personaObserver, theaterObserver, shadowObserver]) observer.disconnect();
    }, { once: true });
    observeChatInput();
}
