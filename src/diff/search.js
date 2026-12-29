/**
 * 净化对比的正文搜索：在整个可见正文的文本节点里按内容匹配，高亮命中字符并联动逐条定位。
 * 搜索只在会话内有效；状态字段由 state.js 持有，这里负责 DOM 侧的查找与回显。
 *
 * 命中用临时 <mark> 包裹字符片段，保留 del/ins 的原始坐标与来源。退出搜索时把 mark 拆回原文。
 */
import { diffRuntimeState, resetDiffSearchState } from './state.js';

/** 清掉上一轮的命中标记，把文本拆回原节点；normalize 合并包裹产生的相邻文本节点。 */
export function clearSearchMarks(contentEl) {
    if (!contentEl) return;
    contentEl.querySelectorAll('mark.blai-diff-search-hit').forEach((mark) => {
        const parent = mark.parentNode;
        if (!parent) return;
        const fragment = document.createDocumentFragment();
        while (mark.firstChild) fragment.appendChild(mark.firstChild);
        parent.replaceChild(fragment, mark);
    });
    contentEl.normalize?.();
}

// Range 使用原文的 UTF-16 偏移。仅在 Unicode 小写映射扩长时记录每个码元的来源，例如 İ → i + 组合点。
function originalOffsets(source) {
    const offsets = [];
    for (let i = 0; i < source.length; i++) {
        const width = source[i].toLowerCase().length;
        for (let j = 0; j < width; j++) offsets.push(i);
    }
    return offsets;
}

/**
 * 收集正文里全部可见文本节点，按查询词找出所有命中并包裹 <mark>。
 * 大小写不敏感、中文按字逐位匹配；匹配只在单个文本节点内进行（跨 del/ins 元素边界的词不保证命中）。
 * 返回按 DOM 顺序排列的命中 mark 节点数组，供计数与逐条定位使用。
 */
export function findSearchHitMarks(contentEl, query) {
    clearSearchMarks(contentEl);
    const needle = String(query || '').trim().toLowerCase();
    if (!needle || !contentEl) return [];

    const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            return node.nodeValue && node.nodeValue.trim()
                && !node.parentElement?.closest?.('.blai-diff-entry-meta, .blai-diff-search-empty, .blai-diff-empty, [data-blai-local-escape]')
                ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        },
    });
    const hits = [];
    while (walker.nextNode()) {
        const node = walker.currentNode;
        const source = node.nodeValue;
        const text = source.toLowerCase();
        let offsets;
        let from = 0;
        while (from < text.length) {
            const at = text.indexOf(needle, from);
            if (at < 0) break;
            if (text.length !== source.length) offsets ??= originalOffsets(source);
            from = at + needle.length;
            const start = offsets ? offsets[at] : at;
            const end = offsets ? offsets[from - 1] + 1 : from;
            hits.push({ node, start, end });
            // 部分命中扩长字符也会包裹整个原字，下一次搜索须越过它的剩余码元。
            while (offsets && offsets[from] === end - 1) from++;
        }
    }

    // 按遍历的逆序包裹，避免切分文本节点使前面的偏移失效。导航仍使用正文顺序。
    if (!hits.length) return [];
    const range = document.createRange();
    const marks = [];
    for (const { node, start, end } of hits.reverse()) {
        if (!node.parentNode) continue;
        range.setStart(node, start);
        range.setEnd(node, end);
        const mark = document.createElement('mark');
        mark.className = 'blai-diff-search-hit';
        try {
            range.surroundContents(mark);
            marks.push(mark);
        } catch {
            // 跳过无法包裹的范围，不影响其余命中。
        }
    }
    return marks.reverse();
}

const getSearchBlocks = content => {
    const blocks = Array.from(content.querySelectorAll('.blai-diff-entry'));
    return blocks.length ? blocks : Array.from(content.children || []).filter(node => node.tagName !== 'HR');
};

export function filterSearchBlocks(content, query, hitCount) {
    if (!content) return;
    content.querySelectorAll('.blai-diff-search-empty').forEach(node => node.remove());
    content.querySelectorAll('.blai-diff-nav-current').forEach(node => node.classList.remove('blai-diff-nav-current'));
    const onlyMatches = diffRuntimeState.diffOnlyMatches !== false && !!query.trim();
    for (const block of getSearchBlocks(content)) {
        block.hidden = onlyMatches && !block.querySelector('mark.blai-diff-search-hit');
    }
    if (!onlyMatches || hitCount) return;
    const empty = document.createElement('div');
    empty.className = 'blai-diff-search-empty';
    empty.textContent = `没有找到“${String(query || '').trim()}”`;
    content.appendChild(empty);
}

/** 搜索态的计数回显；index 为命中序号（命中为空时固定 0/N）。 */
export function syncSearchCount(hitCount) {
    const raw = diffRuntimeState.diffSearchIndex;
    const index = hitCount === 0 ? -1 : Math.min(Math.max(raw, -1), hitCount - 1);
    diffRuntimeState.diffSearchIndex = index;
    const count = document.getElementById('blai-diff-search-count');
    if (count) count.textContent = `${index < 0 ? 0 : index + 1} / ${hitCount}`;
    const empty = hitCount === 0;
    const prev = document.getElementById('blai-diff-search-prev');
    const next = document.getElementById('blai-diff-search-next');
    if (prev) prev.disabled = empty;
    if (next) next.disabled = empty;
}

/** 退出搜索态时清空查询与高亮，恢复常态导航的展示。 */
export function clearSearchState(contentEl) {
    resetDiffSearchState();
    filterSearchBlocks(contentEl, '', 0);
    clearSearchMarks(contentEl);
    const input = document.getElementById('blai-diff-search-input');
    if (input) input.value = '';
    syncSearchCount(0);
}
