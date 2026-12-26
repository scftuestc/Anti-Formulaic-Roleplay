// Owns bottom Difference-entry layout only. Message tracking and text mutation stay elsewhere.
import { streamingRuntimeState } from '../host/streamingState.js';

const placementClassSelector = '.mes, .swipeRightBlock, .swipe_right, .swipes-counter';

function hasLayoutBox(node) {
    const rect = node?.getBoundingClientRect?.();
    return Boolean(rect && rect.width > 0 && rect.height > 0);
}

function isEffectivelyVisible(node) {
    if (!node) return false;
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
    return (!style || (style.display !== 'none' && style.visibility !== 'hidden'
        && (style.opacity === undefined || (Number(style.opacity) || 0) > 0))) && hasLayoutBox(node);
}

function resolveNativeAnchors(swipeBlock) {
    const arrow = swipeBlock?.querySelector('.swipe_right');
    const counter = swipeBlock?.querySelector('.swipes-counter');
    if (!isEffectivelyVisible(arrow) && !isEffectivelyVisible(counter)) return null;
    const horizontal = hasLayoutBox(counter) ? counter : (hasLayoutBox(arrow) ? arrow : null);
    const vertical = hasLayoutBox(arrow) ? arrow : horizontal;
    return horizontal && vertical ? { horizontal, vertical } : null;
}

function syncBottomOffset(button, anchors) {
    const apply = () => {
        if (button.isConnected === false || !anchors) return;
        const buttonRect = button.getBoundingClientRect();
        const horizontal = anchors.horizontal.getBoundingClientRect();
        const vertical = anchors.vertical.getBoundingClientRect();
        const hostRect = button.offsetParent?.getBoundingClientRect();
        if (!buttonRect.width || !horizontal.width || !vertical.height || !hostRect) return;
        const right = Math.max(0, hostRect.right - (horizontal.left - 8));
        const bottom = Math.max(0, hostRect.bottom - (vertical.top + vertical.height / 2 + buttonRect.height / 2));
        button.style.setProperty('--blai-diff-swipe-offset', `${right.toFixed(1)}px`);
        button.style.setProperty('--blai-diff-bottom-offset', `${bottom.toFixed(1)}px`);
    };
    apply();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
    else if (typeof setTimeout === 'function') setTimeout(apply, 0);
}

function createBottomButton(index) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'blai-diff-btn blai-diff-btn-bottom fa-solid fa-clock-rotate-left interactable';
    button.title = '净化前文透视 (尾部触发)';
    button.setAttribute('aria-label', '净化前文透视');
    button.setAttribute('data-index', String(index));
    return button;
}

export function placeBottomDiffButton({
    messageNode, contentBlock, swipeBlock, index, shouldShow, showBottomButton, existingBottom, row,
}) {
    if (!shouldShow || !showBottomButton) {
        existingBottom?.remove();
        if (row && !row.querySelector('.blai-diff-btn-bottom')) row.remove();
        return;
    }

    const anchors = resolveNativeAnchors(swipeBlock);
    if (anchors) {
        row?.remove();
        const button = existingBottom || createBottomButton(index);
        if (button.parentElement !== messageNode) messageNode.appendChild(button);
        button.setAttribute('data-index', String(index));
        syncBottomOffset(button, anchors);
        return;
    }

    const standaloneRow = row || document.createElement('div');
    standaloneRow.className = 'blai-diff-bottom-row blai-diff-bottom-row--standalone';
    if (!standaloneRow.parentElement) contentBlock.appendChild(standaloneRow);
    else if (standaloneRow.isConnected === false) contentBlock.appendChild(standaloneRow);
    const button = existingBottom || createBottomButton(index);
    if (button.parentElement !== standaloneRow) standaloneRow.appendChild(button);
    button.setAttribute('data-index', String(index));
    button.style.removeProperty('--blai-diff-swipe-offset');
    button.style.removeProperty('--blai-diff-bottom-offset');
}

export function isPlacementClassMutation(mutation) {
    return mutation?.type === 'attributes'
        && mutation.target?.nodeType === 1
        && mutation.target.matches?.(placementClassSelector) === true;
}

export function shouldDeferDiffNodeProjection() {
    return streamingRuntimeState.isStreamingGeneration === true;
}

export function scheduleDiffReinjectionAfterGeneration(injectDiffButtons) {
    const reinject = () => {
        if (typeof document === 'undefined') return;
        injectDiffButtons();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(reinject);
    else if (typeof setTimeout === 'function') setTimeout(reinject, 0);
    else reinject();
}
