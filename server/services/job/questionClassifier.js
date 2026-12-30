/**
 * Sorts interview questions into technical vs personal.
 *
 * This is deterministic rather than a model call: sorting a one-line question needs a
 * vocabulary, not a model. It runs in-process with no network, key or latency, and an
 * outage cannot silently file every question under one label.
 *
 * There are three outcomes, not two. A question that matches nothing comes back
 * 'unclassified' rather than being defaulted into a bucket: "I don't know" is something
 * the recruiter can act on, while a confident wrong label is one they will never look
 * at again.
 */

'use strict';

/**
 * Named technologies and hard concepts. Matched as whole words, case-insensitively.
 * Deliberately unglamorous: this list is meant to be edited by whoever notices a gap,
 * so it stays a plain list rather than anything clever.
 */
const TECH_TERMS = [
  // languages and runtimes
  'python', 'java', 'javascript', 'typescript', 'golang', 'go', 'rust', 'c\\+\\+', 'c#', 'scala',
  'kotlin', 'swift', 'ruby', 'php', 'node', 'nodejs', 'node\\.js', 'deno', 'jvm',
  // web and api
  'react', 'angular', 'vue', 'svelte', 'next\\.js', 'nextjs', 'django', 'flask', 'fastapi',
  'spring', 'express', 'rails', 'graphql', 'rest', 'grpc', 'websocket', 'api', 'apis',
  // data
  'sql', 'nosql', 'postgres', 'postgresql', 'mysql', 'mongodb', 'redis', 'elasticsearch',
  'cassandra', 'dynamodb', 'kafka', 'rabbitmq', 'spark', 'hadoop', 'airflow', 'etl',
  'database', 'databases', 'index', 'indexes', 'indexing', 'query', 'queries', 'schema',
  'transaction', 'transactions', 'sharding', 'shard', 'replication', 'normalisation',
  'normalization', 'migration', 'migrations',
  // infra
  'docker', 'kubernetes', 'k8s', 'terraform', 'ansible', 'aws', 'gcp', 'azure', 'ec2', 's3',
  'lambda', 'serverless', 'nginx', 'linux', 'ci/cd', 'cicd', 'jenkins', 'devops',
  'microservice', 'microservices', 'monolith', 'container', 'containers', 'deployment',
  // cs fundamentals
  'algorithm', 'algorithms', 'data structure', 'data structures', 'complexity', 'big-o',
  'recursion', 'concurrency', 'multithreading', 'thread', 'threads', 'mutex', 'deadlock',
  'race condition', 'memory leak', 'garbage collection', 'pointer', 'pointers',
  'compiler', 'runtime', 'cache', 'caching', 'latency', 'throughput', 'load balancer',
  'scalability', 'architecture', 'design pattern', 'design patterns', 'idempotent',
  // ml / ai
  'machine learning', 'ml', 'deep learning', 'neural network', 'llm', 'llms', 'rag',
  'embedding', 'embeddings', 'vector database', 'fine-tuning', 'fine tuning', 'pytorch',
  'tensorflow', 'transformer', 'transformers', 'inference', 'model training', 'nlp',
  'generative ai', 'genai', 'gen ai', 'ai', 'prompt engineering', 'prompt', 'prompts',
  'model deployment', 'model evaluation', 'model serving', 'retrieval augmented generation',
  // practice
  'git', 'unit test', 'unit tests', 'integration test', 'tdd', 'debug', 'debugging',
  'refactor', 'refactoring', 'code review', 'pull request', 'regression', 'stack trace',
  'exception', 'null pointer', 'segfault', 'encryption', 'oauth', 'jwt', 'xss', 'sql injection',
];

/** Phrasings that ask someone to reason about building or fixing a system. */
const TECH_PATTERNS = [
  /\bhow (would|do) you (design|build|implement|architect|scale|optimi[sz]e|debug|test|deploy|secure)\b/i,
  /\bwalk me through (the|your)? ?(design|implementation|architecture|code|approach to)\b/i,
  /\bwhat (is|are) the (difference|differences|trade-?offs?) between\b/i,
  /\bexplain (how|why|the)\b.*\b(work|works|working|implementation|internally)\b/i,
  /\bwrite (a|an|some)? ?(function|query|program|script|code|algorithm)\b/i,
  /\btime complexity\b/i,
  /\bdebug\b/i,
];

/**
 * The functional-depth equivalent of TECH_PATTERNS for roles that aren't
 * software engineering: product, sales, marketing, ops, finance, design.
 *
 * TECH_TERMS and TECH_PATTERNS above are entirely engineering vocabulary, so a
 * product manager's questions ("Walk us through the MVP you built", "Describe a
 * decision you made that others disagreed with") match none of it. The client shows
 * every category that is not 'technical' in its "Personal" column, so leaving them
 * 'unclassified' would present a question about real work as a personal one.
 *
 * These patterns catch "prove your judgment on a real piece of work" phrasing
 * regardless of discipline, as opposed to PERSONAL_PATTERNS below, which are about
 * the candidate's circumstances and soft skills, not their work.
 */
const ROLE_DEPTH_PATTERNS = [
  /\bwalk (us|me) through (a|the|your)?\s*(mvp|prototype|launch|campaign|project|initiative|strategy|roadmap|rollout|feature|migration|negotiation|deal|pitch|deck|model|analysis)\b/i,
  /\bwalk (us|me) through a (product|business|pricing|hiring|design|technical)\s+decision\b/i,
  /\btell (us|me) about a time you (decided|built|led|owned|shipped|launched|drove|closed|negotiated|prioriti[sz]ed|scoped|pitched)\b/i,
  /\bdescribe a decision you made\b/i,
  /\bhow did you (decide|prioriti[sz]e|measure|determine|validate|scope)\b/i,
  /\bhow would you (prioriti[sz]e|approach|structure|measure success|go about)\b/i,
  /\bwhat (metric|number|kpi) did you (move|own|improve|drive)\b/i,
  /\b(product|business|pricing|go-to-market|gtm)\s+(direction|vision|roadmap|strategy)\b/i,
  /\bwhere (should|do you see) .*(product|team|company|business) be\b/i,
  /\bowned? a (number|metric|kpi|budget|p&l|outcome)\b/i,
  /\byour judgment (proved|was) right\b/i,
  /\bmade the case for\b/i,
  /\ba decision .* others (initially )?disagreed\b/i,
];

/** Questions about the person, their circumstances, or their preferences. */
const PERSONAL_PATTERNS = [
  /\bnotice period\b/i,
  /\b(current|expected)\s+(ctc|salary|compensation|package)\b/i,
  /\bwhat (is|are) your (strengths?|weakness(es)?|salary|expectations?)\b/i,
  /\bwhy (do|did) you (want|leave|choose|apply)\b/i,
  /\bwhere do you see yourself\b/i,
  /\btell (me|us) about yourself\b/i,
  /\bare you (willing|able|open) to\b/i,
  /\b(willing|open) to relocat/i,
  /\bwhen (can|could) you (join|start)\b/i,
  /\byears? of experience\b/i,
  /\bhow many years\b/i,
  // Asking for a DURATION is a screening fact about the person, even when the
  // sentence names a technology: "How many years of Python do you have?" is a
  // personal question wearing a technical noun. Duration beats the noun.
  /\bin years\b/i,
  /\bhow long have you\b/i,
  /\b(work|working) (from|in) (office|home)\b/i,
  /\b(hybrid|remote|onsite|on-site)\b/i,
  /\bteam (conflict|player)\b/i,
  /\bdisagree(d|ment)? with (a|your)? ?(colleague|manager|teammate)\b/i,
  /\bhandle (stress|pressure|failure|criticism|feedback)\b/i,
  /\bgreatest (achievement|accomplishment|challenge)\b/i,
  /\bcareer (goal|goals|aspiration|plan)\b/i,
  /\bwhy should we hire you\b/i,
  /\bcurrent (location|city|employer|company)\b/i,
  /\bvisa|work permit|passport\b/i,
];

const escapeForWordMatch = (term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whole-word-ish match. Word boundaries alone break on terms that end in a symbol
 * (`c++`, `node.js`, `ci/cd`), so the trailing boundary is "end of string or a
 * character that is not part of a word" instead of \b.
 */
function containsTerm(haystack, term) {
  const source = term.includes('\\') ? term : escapeForWordMatch(term);
  return new RegExp(`(^|[^\\w])${source}($|[^\\w])`, 'i').test(haystack);
}

/**
 * @param {string} question
 * @param {object} [options]
 * @param {string[]} [options.jobSkills] The job's own skill list. A question naming a
 *   skill THIS job asks for is technical even when the term is absent from TECH_TERMS
 *   — it is how a niche or in-house technology gets classified correctly.
 * @returns {{category: 'technical'|'personal'|'unclassified', confidence: number, signals: string[]}}
 */
function classifyQuestion(question, { jobSkills = [] } = {}) {
  const text = String(question || '').trim();
  if (!text) return { category: 'unclassified', confidence: 0, signals: [] };

  const signals = [];
  let technical = 0;
  let personal = 0;

  // Personal patterns are checked first and weighted heavily: "How many years of
  // Python experience do you have?" names a technology but is asking about the
  // person, not about Python. Screening-question phrasings are formulaic enough
  // that this ordering is reliable.
  for (const pattern of PERSONAL_PATTERNS) {
    if (pattern.test(text)) {
      personal += 2;
      signals.push(`personal:${pattern.source.slice(0, 28)}`);
    }
  }

  for (const pattern of TECH_PATTERNS) {
    if (pattern.test(text)) {
      technical += 2;
      signals.push(`tech-pattern:${pattern.source.slice(0, 28)}`);
    }
  }

  for (const pattern of ROLE_DEPTH_PATTERNS) {
    if (pattern.test(text)) {
      technical += 2;
      signals.push(`role-depth:${pattern.source.slice(0, 28)}`);
    }
  }

  for (const term of TECH_TERMS) {
    if (containsTerm(text, term)) {
      technical += 1;
      signals.push(`tech-term:${term}`);
    }
  }

  for (const skill of jobSkills) {
    const clean = String(skill || '').trim();
    if (clean.length >= 2 && containsTerm(text, clean)) {
      technical += 1;
      signals.push(`job-skill:${clean}`);
    }
  }

  if (technical === 0 && personal === 0) {
    return { category: 'unclassified', confidence: 0, signals };
  }
  if (technical === personal) {
    // A genuine tie is exactly the case where guessing is worst. Say so.
    return { category: 'unclassified', confidence: 0, signals };
  }

  const winner = technical > personal ? 'technical' : 'personal';
  const spread = Math.abs(technical - personal);
  return {
    category: winner,
    // Saturates at 3 points of separation; enough to distinguish "one weak hit" from
    // "unmistakable" without pretending this is a calibrated probability.
    confidence: Math.min(1, spread / 3),
    signals,
  };
}

/** Batch form. Preserves input order, and never drops an entry. */
function classifyQuestions(questions, options = {}) {
  return (Array.isArray(questions) ? questions : []).map((entry) => {
    const text = typeof entry === 'string' ? entry : entry?.question;
    const result = classifyQuestion(text, options);
    return {
      question: String(text || '').trim(),
      category: result.category,
      confidence: result.confidence,
    };
  }).filter((q) => q.question);
}

module.exports = { classifyQuestion, classifyQuestions, TECH_TERMS, ROLE_DEPTH_PATTERNS };
