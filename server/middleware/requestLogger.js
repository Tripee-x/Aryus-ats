const requestLogger = (req, res, next) => {
    const start = Date.now();
    const timestamp = new Date().toISOString();

    res.on('finish', () => {
        const ms = Date.now() - start;
        const status = res.statusCode;
        const color = status >= 500 ? '\x1b[31m' : status >= 400 ? '\x1b[33m' : '\x1b[32m';
        console.log(`[${timestamp}] ${req.method} ${req.url} ${color}${status}\x1b[0m (${ms}ms)`);
    });

    next();
};

module.exports = requestLogger;
