'use strict';
// Makes a value safe to hand to Prisma as a Json column value.
//
// Prisma rejects `undefined` inside a JSON array ("Invalid value for argument
// `classifications[0]`") with a PrismaClientValidationError, so a single undefined in
// the second-opinion record would fail the whole save of a candidate. This applies
// JSON.stringify's own rules up front, without ever throwing:
//
//   undefined / function / symbol in an array     -> null
//   undefined / function / symbol as an object key -> key dropped
//   NaN, Infinity                                  -> null
//   Date                                           -> ISO string (null if invalid)
//   bigint                                         -> decimal string
//   a circular reference                           -> null at the point it loops
//
// Prisma.DbNull / JsonNull / AnyNull are instructions to Prisma, not values, so any
// object that is not a plain object or array passes through untouched. Strings are
// returned as they are: this is for Json columns, never for encrypted text columns.

const isPlainObject = (v) => {
    if (v === null || typeof v !== 'object') return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
};

const unsupported = (v) => v === undefined || typeof v === 'function' || typeof v === 'symbol';

function walk(value, ancestors) {
    if (value === null) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'string' || typeof value === 'boolean') return value;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (Array.isArray(value)) {
        if (ancestors.has(value)) return null;
        ancestors.add(value);
        const out = value.map((item) => (unsupported(item) ? null : walk(item, ancestors)));
        ancestors.delete(value);
        return out;
    }
    if (isPlainObject(value)) {
        if (ancestors.has(value)) return null;
        ancestors.add(value);
        const out = {};
        for (const key of Object.keys(value)) {
            const item = value[key];
            if (!unsupported(item)) out[key] = walk(item, ancestors);
        }
        ancestors.delete(value);
        return out;
    }
    // Prisma.DbNull and friends, Buffers, class instances: not ours to rewrite.
    return value;
}

/** A JSON-safe copy of `value`. `undefined` stays `undefined` (the field is simply not written). */
function jsonSafe(value) {
    if (unsupported(value)) return undefined;
    try {
        return walk(value, new WeakSet());
    } catch {
        return null;
    }
}

/** `data` with `jsonSafe` applied to the named Json columns; every other field is left alone. */
function jsonSafeColumns(data, columns) {
    if (!data || typeof data !== 'object') return data;
    const out = { ...data };
    for (const column of columns) {
        if (Object.prototype.hasOwnProperty.call(out, column)) {
            const safe = jsonSafe(out[column]);
            if (safe === undefined) delete out[column];
            else out[column] = safe;
        }
    }
    return out;
}

module.exports = { jsonSafe, jsonSafeColumns };
