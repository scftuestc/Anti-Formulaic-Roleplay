// Only the list operations used by the diagnostics renderer.
export function diagnosticList() {
    const children = [];
    let empty = '';
    const ownerDocument = {
        createElement() {
            const detail = {};
            return {
                dataset: {}, querySelector: () => detail,
                remove() { children.splice(children.indexOf(this), 1); },
                toggle(open) { this.open = open; this.ontoggle(); return detail.textContent; },
            };
        },
    };
    return {
        children, ownerDocument,
        closest: () => ({ getAttribute: () => 'false' }),
        set textContent(value) { empty = value; children.length = 0; },
        get textContent() { return empty; },
        insertBefore(node, before) {
            if (children.includes(node)) node.remove();
            children.splice(before ? children.indexOf(before) : children.length, 0, node);
        },
    };
}
