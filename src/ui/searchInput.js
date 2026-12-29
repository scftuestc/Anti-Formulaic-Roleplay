// Coalesce expensive list and text searches. Owners cancel pending work on exit or bulk actions.
export function bindSearchInput(selector, search) {
    let timer;
    const cancel = () => clearTimeout(timer);
    const events = 'compositionstart input compositionend';
    $(document).off(events, selector).on(events, selector, function(event) {
        cancel();
        if (event.type === 'compositionstart' || event.isComposing || event.originalEvent?.isComposing) return;
        timer = setTimeout(() => search(this), 100);
    });
    return cancel;
}
