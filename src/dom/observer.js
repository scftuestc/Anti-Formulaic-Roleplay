/** Owns host DOM observation, Diff-button projection, and chat-input rewriting. Finalized message text is not mutated here. */
import { getAppContext } from '../host/appContext.js';
import { streamingRuntimeState } from '../host/streamingState.js';
import { applyScopedReplacementsWithTrackedRanges, buildProcessors } from '../rules/engine.js';
import { isAllowedChatInputElement, isProtectedNode } from './protection.js';
import { syncPersonaDescriptionProtectionControl } from '../ui/personaProtection.js';
import { getLatestTrackableDiffIndices, isAssistantMessage } from '../diff/tracking.js';
import { resolveMessageIndexFromDomNode } from './message.js';

let isPurifying = false;

export function initPersonaProtectionObserver() {
    syncPersonaDescriptionProtectionControl();
    const personaProtectionIntervalId = setInterval(syncPersonaDescriptionProtectionControl, 1000);
    window.addEventListener('beforeunload', () => clearInterval(personaProtectionIntervalId), { once: true });
}

function collectMessageNodes(node, bucket) {
    if (!node || node.nodeType !== 1) return;
    if (node.matches?.('.mes')) bucket.push(node);
    node.querySelectorAll?.('.mes').forEach((mes) => bucket.push(mes));
}

function collectDiffButtonIndex(messageNode, retainedDiffIndices, touchedMessageIndices) {
    const { chat } = getAppContext();
    const index = resolveMessageIndexFromDomNode(messageNode);
    if (index < 0 || !Array.isArray(chat) || !isAssistantMessage(chat[index])) return -1;
    if (!retainedDiffIndices.has(index) || touchedMessageIndices.has(index)) return -1;
    touchedMessageIndices.add(index);
    return index;
}

function rewriteChatInput(field) {
    if (!isAllowedChatInputElement(field) || isProtectedNode(field) || !buildProcessors().length) return;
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
    const chatObserver = new MutationObserver((mutations) => {
        if (isPurifying || streamingRuntimeState.isStreamingGeneration === true) return;

        const retainedDiffIndices = new Set(getLatestTrackableDiffIndices());
        const touchedMessageIndices = new Set();
        isPurifying = true;
        try {
            for (let mi = 0; mi < mutations.length; mi++) {
                const m = mutations[mi];
                // A host can replace only a message's toolbar, without adding
                // another .mes node. Restore its controls after that render.
                const owner = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest?.('.mes');
                if (owner) collectDiffButtonIndex(owner, retainedDiffIndices, touchedMessageIndices);
                for (let ni = 0; ni < m.addedNodes.length; ni++) {
                    const node = m.addedNodes[ni];
                    if (node.nodeType === 1) {
                        const messageNodes = [];
                        collectMessageNodes(node, messageNodes);
                        messageNodes.forEach((mesNode) => {
                            collectDiffButtonIndex(mesNode, retainedDiffIndices, touchedMessageIndices);
                        });
                    }
                }
            }
        } finally {
            chatObserver.takeRecords();
            if (touchedMessageIndices.size > 0) injectDiffButtons([...touchedMessageIndices]);
            isPurifying = false;
        }
    });

    const chatEl = document.getElementById('chat');
    if (chatEl) chatObserver.observe(chatEl, { childList: true, subtree: true, characterData: true });

    let currentTheaterShadow = null;
    const theaterIntervalId = setInterval(() => {
        const theaterHost = document.querySelector('#t-output-content .t-shadow-host');
        if (theaterHost && theaterHost.shadowRoot) {
            if (currentTheaterShadow !== theaterHost) {
                chatObserver.observe(theaterHost.shadowRoot, { childList: true, subtree: true, characterData: true });
                currentTheaterShadow = theaterHost;
            }
        } else {
            currentTheaterShadow = null;
        }
    }, 800);
    window.addEventListener('beforeunload', () => clearInterval(theaterIntervalId), { once: true });

    observeChatInput();
}
