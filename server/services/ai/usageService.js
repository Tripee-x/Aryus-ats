'use strict';
const { rangeStart } = require('./usageStats');

// The admin usage screen's read side. attribution() answers "which job, which candidate" in rupees;
// the range key ('7d', '30d', 'today', 'all') becomes the window the repository filters on.
function createAiUsageService({ aiUsageRepo, now = () => new Date() }) {
  return {
    attribution: ({ range = '30d' } = {}) => aiUsageRepo.attribution({ since: rangeStart(range, now()) }),
  };
}

module.exports = { createAiUsageService };
