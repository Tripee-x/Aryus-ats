'use strict';
const { isKnownTechnology, isConceptVocabulary } = require('../ingestion/techLexicon');

// A requirement names a family; a resume names members. "AWS" is evidenced by
// "SQS on ECS". Keys and members are lowercased here with . / + # kept, so a name
// whose punctuation is part of it ("c#", ".net") can still be recognised as such;
// predicates.containsTerm folds further (all punctuation to spaces) when it matches.
// Keep this list short and uncontroversial: every member must be something no
// recruiter would dispute counts as the family.
const FAMILIES = Object.freeze({
    aws: ['aws', 'amazon web services', 'ec2', 's3', 'sqs', 'sns', 'ecs', 'eks', 'rds', 'lambda', 'dynamodb', 'cloudwatch', 'kinesis', 'aurora', 'fargate'],
    gcp: ['gcp', 'google cloud', 'bigquery', 'cloud run', 'gke', 'pub/sub', 'pubsub', 'cloud functions'],
    azure: ['azure', 'aks', 'azure functions', 'cosmos db', 'app service'],
    postgresql: ['postgresql', 'postgres', 'psql', 'aurora postgresql'],
    'node.js': ['node.js', 'nodejs', 'node', 'express', 'nestjs', 'fastify'],
    kubernetes: ['kubernetes', 'k8s', 'eks', 'gke', 'aks', 'helm'],
    kafka: ['kafka', 'msk', 'confluent'],
    'spring boot': ['spring boot', 'springboot'],
    typescript: ['typescript', 'ts'],
    // CONCEPTS (see isConceptTerm). Only spellings that mean the same thing: the singular and the spaced or hyphenated form
    // of one word, an abbreviation everyone uses. "Distributed systems" or "service-oriented" is NOT microservices, and
    // "containerisation" is not Kubernetes: a neighbour is not a synonym. A rubric that names a member ("Microservice") is
    // read as its family (CONCEPT_FAMILY_OF), which the tool families above are not: "Postgres" in a rubric stays "Postgres".
    microservices: ['microservices', 'microservice', 'micro services', 'micro service'],
    'service oriented architecture': ['service oriented architecture', 'service oriented architectures', 'soa'],
    'domain driven design': ['domain driven design', 'ddd'],
    'test driven development': ['test driven development', 'tdd'],
});
const CONCEPT_FAMILIES = Object.freeze(['microservices', 'service oriented architecture', 'domain driven design', 'test driven development']);
const CONCEPT_FAMILY_OF = new Map(CONCEPT_FAMILIES.flatMap((key) => FAMILIES[key].map((member) => [member, key])));
const fold = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9\s./+#]/g, ' ').replace(/\s+/g, ' ').trim();
function termsFor(skill) {
    const k = fold(skill);
    // A concept's family is found from any of its spellings; a tool's only from its own name (see FAMILIES).
    const key = FAMILIES[k] ? k : CONCEPT_FAMILY_OF.get(k);
    return key ? [...new Set([k, ...FAMILIES[key]])] : [k];
}

/**
 * Is this requirement a CONCEPT (an architecture, a practice, a method) rather than a concrete named tool?
 *
 * The rule, in this order, decided from the lexicon alone (no rule ids, no words of any corpus):
 *   1. a name techLexicon knows, or a phrase containing one (Kafka, Go, "Java development"), is a TOOL;
 *   2. a name in a tool family above (AWS, Postgres, EKS) is a TOOL;
 *   3. a concept family member ("Micro-services") or a term in the concept vocabulary (techLexicon.isConceptVocabulary:
 *      "code review", "test driven development", anything ending on architecture / design / patterns / practices ...)
 *      is a CONCEPT;
 *   4. anything else, a term nothing here has heard of, is a TOOL, which is the stricter reading.
 */
function isConceptTerm(term) {
    const k = fold(term);
    if (!k) return false;
    if (isKnownTechnology(term)) return false;
    if (FAMILIES[k] ? !CONCEPT_FAMILIES.includes(k) : Object.entries(FAMILIES).some(([family, members]) => !CONCEPT_FAMILIES.includes(family) && members.includes(k))) return false;
    return CONCEPT_FAMILY_OF.has(k) || isConceptVocabulary(term);
}

// ── Terms a folded match cannot be trusted with ──────────────────────────────
//
// Folding lowercases and strips punctuation. That is right for "Node.js" vs
// "node js", and wrong for three kinds of term, each of which matches prose:
//   - short names collide with ordinary words: "Go" in "go-live", "R" in "R&D";
//   - punctuation at the edge of a name is lost: "C#" and "C++" fold to "c"
//     ("C-level", "Series C"), ".NET" folds to "net" ("net revenue");
//   - some family members are English words: "at the helm", "American Express",
//     "graph node", "Java lambda expressions", "the Aurora design system", "TS".
// For these, a role counts as evidence only when the skills list claims the term,
// or when the role spells it exactly as below, case and punctuation intact. An
// empty list means only a claimed term counts: "TS" is also time series, test
// suite and Telangana State.
const EXACT_SPELLINGS = Object.freeze({
    go: ['Go'],
    r: ['R'],
    c: ['C'],
    'c#': ['C#'],
    'c++': ['C++'],
    '.net': ['.NET'],
    s3: ['S3'],
    ts: [],
    helm: ['Helm'],
    express: ['Express.js', 'ExpressJS', 'express.js', 'expressjs'],
    node: ['Node'],
    lambda: ['Lambda function', 'Lambda functions'],
    aurora: ['Amazon Aurora', 'Aurora PostgreSQL', 'Aurora MySQL', 'Aurora Serverless'],
    'app service': ['App Service'],
});
const ENGLISH_WORDS = new Set(['helm', 'express', 'node', 'lambda', 'aurora', 'ts', 'app service']);

/** Punctuation at the edge of the name, which a fold drops entirely ("c#" -> "c"). */
const losesPunctuation = (term) => /^[^a-z0-9]|[^a-z0-9]$/.test(fold(term));

function isAmbiguous(term) {
    const t = fold(term);
    const folded = t.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    return folded.length <= 2 || losesPunctuation(t) || ENGLISH_WORDS.has(t);
}

// ── Word forms ───────────────────────────────────────────────────────────────
//
// A role that says "Dockerized services" describes doing Docker, but a whole-word
// match refuses it and the candidate fails with "appears only in the skills list".
//
// A term may therefore be followed by a SMALL whitelisted suffix. The list is
// deliberately short: every entry must turn a tool name into a verb or noun about
// using it, and nothing else. "-based" / "-driven" ("Kubernetes-based") and "'s"
// need no entry here: the fold turns the hyphen and the apostrophe into a space, so
// the whole-word match already sees "kubernetes based" and "docker s".
//
// It is offered ONLY where a suffix cannot turn the name into something else:
//   - not to an ambiguous term. isAmbiguous() stays authoritative: "Go" must never
//     match "go-live", "goes" or "going", and "Node" must never match "nodes";
//   - not to a name shorter than four letters ("Git" is not "GitHub" or "gits");
//   - not to a name that is also an ordinary English word (WORD_LIKE below), because
//     "React" + ed/s/ing is "reacted", "reacts", "reacting" and "Excel" + s is
//     "excels". For these the whole-word match is all the evidence there is.
// A suffix that is not on the list never matches: Java is not JavaScript, Kafka is
// not Kafkaesque, Redis is not Redistributed, Terraform is not Terraformer.
//
// Containerization is NOT treated as Docker. FAMILIES has no Docker entry, and a
// role that containerised services with Podman or Buildah did not use Docker.
const WORD_FORM_SUFFIXES = Object.freeze([
    'ization', 'isation', 'izing', 'ising', 'ized', 'ised', 'ize', 'ise', 'ed', 'ing', 's',
]);
const MIN_WORD_FORM_LENGTH = 4;
const WORD_LIKE = new Set([
    'react', 'spring', 'rust', 'swift', 'excel', 'spark', 'flask', 'hive', 'ruby', 'rails',
    'jest', 'chef', 'puppet', 'oracle', 'unity', 'dart', 'storm', 'flutter', 'cypress', 'celery',
    'vault', 'snowflake', 'elixir', 'ember', 'grunt', 'mocha', 'jasmine', 'notion', 'slack',
    'rest', 'make', 'shell', 'bash', 'bean', 'flux', 'sass', 'less', 'pipe', 'kanban',
]);

/** May a role's inflected form of this term ("Dockerized") count as the term itself? */
function allowsWordForms(term) {
    if (isAmbiguous(term)) return false;
    const t = fold(term).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    return t.replace(/\s/g, '').length >= MIN_WORD_FORM_LENGTH && !WORD_LIKE.has(t);
}

/**
 * The exact spellings that evidence an ambiguous term without a skills-list claim.
 * A term with no entry above is the requirement itself ("F#", "ML"), so the
 * requirement as the rubric wrote it is the spelling.
 */
function exactSpellings(term, requested) {
    const t = fold(term);
    if (Object.prototype.hasOwnProperty.call(EXACT_SPELLINGS, t)) return EXACT_SPELLINGS[t];
    const written = String(requested || '').trim();
    return written && fold(written) === t ? [written] : [];
}

module.exports = {
    termsFor, isConceptTerm, FAMILIES, CONCEPT_FAMILIES, EXACT_SPELLINGS, isAmbiguous, losesPunctuation, exactSpellings,
    allowsWordForms, WORD_FORM_SUFFIXES,
};
