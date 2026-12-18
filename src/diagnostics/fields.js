// Owns validation of shared local diagnostic fields. Model names stay out of shared reports.
export function safeDiagnosticTime(value) {
    if (typeof value !== 'string' || value.length !== 24) return '';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString() === value ? value : '';
}

export function safeDiagnosticModel(value) {
    if (typeof value !== 'string' || !/^[\p{L}\p{N}._:/-]{1,160}$/u.test(value)) return '';
    return /:\/\/|(?:^|\/)sk-/i.test(value) ? '' : value;
}
