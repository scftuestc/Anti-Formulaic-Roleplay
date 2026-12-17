// Owns failure categories shared by resource writers and Shujuku validation.
// Error text stays with the live review. Only fixed categories reach diagnostics.
export class DeepCleanWriteError extends Error {
    constructor(reason, message, options) {
        super(message, options);
        this.reason = reason;
    }
}

// The server accepted a write. Retrying the whole unit could lose later edits.
export class DeepCleanPartialWriteError extends Error {}

// A cancelled write has no receipt. Already issued requests still finish verification.
export class DeepCleanWriteStopped extends Error {}

export function getDeepCleanWriteFailure(error) {
    const partial = error instanceof DeepCleanPartialWriteError;
    const cause = partial ? error.cause : error;
    if (cause instanceof DeepCleanWriteError) return cause.reason;
    if (cause instanceof DeepCleanWriteStopped) return 'stopped_after_write';
    const status = cause?.status;
    if (Number.isInteger(status) && status >= 100 && status <= 599) return `http_${status}`;
    return partial ? 'verification_failed' : 'write_error';
}
