class DomainError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
  }
}

const notFound = (what) => new DomainError('NOT_FOUND', `${what} not found.`, 404);
const forbidden = (message) => new DomainError('FORBIDDEN', message, 403);
const conflict = (message) => new DomainError('CONFLICT', message, 409);
const invalid = (message) => new DomainError('INVALID', message, 400);

module.exports = { DomainError, notFound, forbidden, conflict, invalid };
