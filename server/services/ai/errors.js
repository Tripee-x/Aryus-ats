class ScreeningModelError extends Error {
  constructor(message, { code, callType, provider, model, cause, status } = {}) {
    super(message);
    this.name = 'ScreeningModelError';
    // TRUNCATED | HTTP_ERROR | INVALID_JSON | NETWORK_ERROR | TIMEOUT | BILLING |
    // BUDGET_EXHAUSTED | REASONING_EXHAUSTED_BUDGET | NO_MODEL
    this.code = code;
    this.callType = callType;
    this.provider = provider;
    this.model = model;
    if (cause) this.cause = cause;
    if (status !== undefined) this.status = status;
  }
}

module.exports = { ScreeningModelError };
