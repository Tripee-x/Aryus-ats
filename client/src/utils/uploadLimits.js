// The hosted app rejects any request body over 4.5 MB before it reaches the API,
// with 413 and plain text. 4 MB of files leaves room for the rest of the form.
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
// What one whole request may hold: a file at the limit plus the form's text fields.
export const MAX_REQUEST_BYTES = MAX_UPLOAD_BYTES + 256 * 1024;
export const MAX_UPLOAD_LABEL = '4 MB';

export function formatFileSize(bytes) {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    // Rounded up, so a file just over the limit is never described as "4.0 MB".
    return `${(Math.ceil((bytes / (1024 * 1024)) * 10) / 10).toFixed(1)} MB`;
}

// The message to show for a file that cannot be sent, or null when it fits.
export function fileTooLargeMessage(file) {
    if (!file || file.size <= MAX_UPLOAD_BYTES) return null;
    return `"${file.name}" is ${formatFileSize(file.size)}. The limit is ${MAX_UPLOAD_LABEL}, so please choose a smaller file.`;
}

export function formDataBytes(formData) {
    let total = 0;
    for (const value of formData.values()) total += typeof value === 'string' ? value.length : value.size;
    return total;
}

// A sentence for a failed response whose body is not the API's JSON (a proxy's
// plain text or an HTML error page).
export function statusMessage(status) {
    if (status === 413) return `That is too much data for one request. Files can be up to ${MAX_UPLOAD_LABEL} in total.`;
    if (status === 429) return 'Too many requests. Please wait a moment and try again.';
    if ([502, 503, 504].includes(status)) return 'The server is not responding right now. Please try again in a moment.';
    return `The server could not complete the request (error ${status}).`;
}

const isPlainBody = (data) => data === null || data === undefined || typeof data === 'string';

// Pages read `err.response.data.error` (some read `.message`). This makes both
// hold a readable sentence for every failed response, and stops an oversized
// form before it is sent.
export function installReadableErrors(instance) {
    instance.interceptors.request.use((config) => {
        if (config.data instanceof FormData && formDataBytes(config.data) > MAX_REQUEST_BYTES) {
            const text = statusMessage(413);
            return Promise.reject(Object.assign(new Error(text), { config, response: { status: 413, data: { error: text, message: text } } }));
        }
        return config;
    });
    instance.interceptors.response.use((response) => response, (error) => {
        if (error.response && isPlainBody(error.response.data)) {
            const text = statusMessage(error.response.status);
            error.response.data = { error: text, message: text };
        }
        return Promise.reject(error);
    });
    return instance;
}
