'use strict';
const rateLimit = require('express-rate-limit');
const { addressOf } = require('../services/demo/visitorLimits');

const WINDOW_MS = 15 * 60 * 1000;

/**
 * Counted per visitor address and never per account: a limit on the account would let
 * anyone lock its owner out by typing wrong passwords. Counts live in memory, so they
 * are per running instance, like the general limit in index.js.
 */
const perAddress = (limit, error, options) => rateLimit({
    windowMs: WINDOW_MS,
    limit,
    keyGenerator: addressOf,
    message: { error },
    standardHeaders: true, // adds Retry-After to a 429
    legacyHeaders: false,
    ...options,
});

// A refused attempt counts; a success, or an error of our own, does not.
const onlyFailures = {
    skipSuccessfulRequests: true,
    requestWasSuccessful: (req, res) => res.statusCode < 400 || res.statusCode >= 500,
};

const createLoginLimits = () => ({
    // One count for all password logins, so switching between them does not add attempts.
    failedLogins: perAddress(10, 'Too many failed sign-in attempts from your network. Please try again in 15 minutes.', onlyFailures),
    // Every request counts: each one can send an email and answers the same for unknown addresses.
    forgotPassword: perAddress(10, 'Too many password reset requests from your network. Please try again in 15 minutes.'),
    resetPassword: perAddress(10, 'Too many failed password resets from your network. Please try again in 15 minutes.', onlyFailures),
});

const createDemoEntryLimit = () => perAddress(30, 'Too many demo sessions from your network. Please try again in 15 minutes.');

module.exports = { createLoginLimits, createDemoEntryLimit };
