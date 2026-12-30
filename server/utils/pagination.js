'use strict';

const whole = (value, fallback) => {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** ?page and ?limit as safe numbers: nonsense gives the default, a huge limit gives `max`. */
function pagination(query = {}, { limit: defaultLimit = 50, max = 500 } = {}) {
    const page = Math.min(whole(query.page, 1), 1000000);
    const limit = Math.min(whole(query.limit, defaultLimit), max);
    return { page, limit, skip: (page - 1) * limit };
}

module.exports = { pagination };
