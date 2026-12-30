/**
 * Technologies named in prose.
 *
 * WHY THIS EXISTS. Resumes rarely give a project an explicit label line such as
 * "Tech: React, Node". They write:
 *
 *   MoodBoard — a Next.js app that generates colour palettes from an uploaded
 *   image. Built with canvas API and deployed on Vercel.
 *   Portfolio site — 3D hero section built with Three.js.
 *
 * Reading only the label would leave the project's Technologies box empty even
 * though the stack is named in the sentence beside it. The screening rubric asks
 * about tools, and a field that is empty for a reason nobody can see reads as a
 * candidate who does not have them.
 *
 * Matching is by an explicit vocabulary rather than by capitalisation, because
 * capitalisation catches sentence starts, product names and people. Two rules keep
 * it honest:
 *
 *   1. CANONICAL CASING is restored on output. A resume writing "nextjs",
 *      "Next JS" or "next.js" all record "Next.js", so a rule matching on the name
 *      matches once rather than three times or never.
 *   2. SHORT AND AMBIGUOUS NAMES need exact case. "Go", "R", "C" as written are
 *      languages; "go", "r" and "c" in a sentence are not, and a lexicon that
 *      cannot tell them apart credits every candidate with Go.
 *
 * Pure. Never throws.
 */

'use strict';

/**
 * Canonical name → the spellings a resume might use for it.
 *
 * Aliases are matched case-insensitively unless the entry is listed in
 * CASE_SENSITIVE below. Dots, spaces and hyphens inside an alias are matched
 * loosely, so "Next.js" also catches "next js" and "nextjs".
 */
const TECHNOLOGIES = {
  // Languages
  JavaScript: ['javascript', 'js'],
  TypeScript: ['typescript', 'ts'],
  Python: ['python'],
  Java: ['java'],
  Kotlin: ['kotlin'],
  Swift: ['swift'],
  Go: ['golang', 'go'],
  Rust: ['rust'],
  Ruby: ['ruby'],
  PHP: ['php'],
  'C#': ['c#', 'csharp', 'c sharp'],
  'C++': ['c++', 'cpp'],
  C: ['c'],
  R: ['r'],
  Scala: ['scala'],
  Dart: ['dart'],
  SQL: ['sql'],
  HTML: ['html', 'html5'],
  CSS: ['css', 'css3'],
  Bash: ['bash', 'shell scripting'],

  // Frontend
  React: ['react', 'react.js', 'reactjs'],
  'React Native': ['react native'],
  'Next.js': ['next.js', 'nextjs', 'next js'],
  'Vue.js': ['vue.js', 'vuejs', 'vue'],
  'Nuxt.js': ['nuxt.js', 'nuxtjs', 'nuxt'],
  Angular: ['angular', 'angularjs'],
  Svelte: ['svelte', 'sveltekit'],
  Redux: ['redux'],
  'Tailwind CSS': ['tailwind css', 'tailwindcss', 'tailwind'],
  Bootstrap: ['bootstrap'],
  'Material UI': ['material ui', 'material-ui', 'mui'],
  'Framer Motion': ['framer motion'],
  GSAP: ['gsap', 'greensock'],
  'Three.js': ['three.js', 'threejs', 'three js'],
  'D3.js': ['d3.js', 'd3js', 'd3'],
  'Canvas API': ['canvas api', 'html canvas', 'canvas'],
  WebGL: ['webgl'],
  WebSockets: ['websockets', 'websocket', 'socket.io', 'socketio'],
  localStorage: ['localstorage', 'local storage'],
  Webpack: ['webpack'],
  Vite: ['vite'],
  jQuery: ['jquery'],

  // Backend / frameworks
  'Node.js': ['node.js', 'nodejs', 'node js', 'node'],
  Express: ['express.js', 'expressjs', 'express'],
  NestJS: ['nestjs', 'nest.js'],
  Django: ['django'],
  Flask: ['flask'],
  FastAPI: ['fastapi', 'fast api'],
  'Spring Boot': ['spring boot', 'springboot', 'spring'],
  Rails: ['ruby on rails', 'rails'],
  Laravel: ['laravel'],
  'ASP.NET': ['asp.net', 'aspnet', '.net'],
  GraphQL: ['graphql'],
  'REST APIs': ['rest api', 'rest apis', 'rest service', 'rest services', 'rest endpoint', 'rest endpoints', 'restful', 'restful api', 'restful apis', 'rest'],
  gRPC: ['grpc'],

  // Data stores
  PostgreSQL: ['postgresql', 'postgres'],
  MySQL: ['mysql'],
  MongoDB: ['mongodb', 'mongo'],
  Redis: ['redis'],
  SQLite: ['sqlite'],
  Elasticsearch: ['elasticsearch', 'elastic search'],
  DynamoDB: ['dynamodb'],
  Cassandra: ['cassandra'],
  Firebase: ['firebase'],
  Supabase: ['supabase'],
  Prisma: ['prisma'],
  Kafka: ['apache kafka', 'kafka'],
  RabbitMQ: ['rabbitmq'],
  Pulsar: ['apache pulsar', 'pulsar'],

  // Cloud / infra
  AWS: ['aws', 'amazon web services'],
  'AWS S3': ['aws s3', 's3'],
  'AWS Lambda': ['aws lambda', 'lambda'],
  CloudFront: ['cloudfront'],
  GCP: ['gcp', 'google cloud'],
  Azure: ['azure'],
  Docker: ['docker'],
  Kubernetes: ['kubernetes', 'k8s'],
  Terraform: ['terraform'],
  Jenkins: ['jenkins'],
  'GitHub Actions': ['github actions'],
  Vercel: ['vercel'],
  Netlify: ['netlify'],
  Heroku: ['heroku'],
  Nginx: ['nginx'],
  Git: ['git'],

  // AI / ML
  PyTorch: ['pytorch'],
  TensorFlow: ['tensorflow'],
  'scikit-learn': ['scikit-learn', 'sklearn', 'scikit learn'],
  Pandas: ['pandas'],
  NumPy: ['numpy'],
  LangChain: ['langchain'],
  LlamaIndex: ['llamaindex', 'llama index'],
  DSPy: ['dspy'],
  'Hugging Face': ['hugging face', 'huggingface'],
  'OpenAI API': ['openai api', 'openai'],
  Pinecone: ['pinecone'],
  Weaviate: ['weaviate'],
  pgvector: ['pgvector'],
  RAG: ['rag', 'retrieval augmented generation', 'retrieval-augmented generation'],
  vLLM: ['vllm'],
  MLflow: ['mlflow'],

  // Design / other
  Figma: ['figma'],
  'Adobe XD': ['adobe xd'],
  Photoshop: ['photoshop', 'adobe photoshop'],
  WordPress: ['wordpress'],
  Jira: ['jira'],
  Selenium: ['selenium'],
  Playwright: ['playwright'],
  Cypress: ['cypress'],
  Jest: ['jest'],
  Pytest: ['pytest'],
};

/**
 * Names whose lowercase form is an ordinary English word. These match only when the
 * resume wrote them with their real casing, so "go to production" does not credit
 * someone with Go and "a c program" does not become C.
 */
const CASE_SENSITIVE = new Set(['Go', 'C', 'R', 'Rust', 'Dart', 'Swift', 'Java']);

/** Aliases that are too generic to match on their own; they need the canonical form. */
const WEAK_ALIASES = new Set(['js', 'ts', 'c', 'r', 'go', 'rest', 'node', 'vue', 'nuxt', 'spring', 'canvas', 'lambda', 's3', 'd3', 'rag', 'express']);

// The bare word "rest" stays a weak alias ("Skills: Java, Rest, MySQL"), but not when the English phrase follows it: "the rest of the
// team", "Rest assured". Same phrase list as jdCoverage.namesTerm's ORDINARY_PHRASE, so the resume and JD sides agree.
const ORDINARY_REST = '(?!\\s+(?:of|assured)\\b)';

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * An alias becomes a pattern that tolerates the punctuation resumes vary on:
 * "Next.js" also matches "next js" and "nextjs".
 */
function aliasPattern(alias) {
  const loose = escapeRegExp(alias).replace(/\\\.|\s+|-/g, '[.\\s-]?');
  return `(?<![\\w.#+])${loose}(?![\\w.]*[\\w])`;
}

// Built once. Longest aliases first, because matching is span-consuming: "Tailwind
// CSS" claims its characters before "CSS" is tried, so one mention of a framework
// does not also credit the language inside its name.
const MATCHERS = Object.entries(TECHNOLOGIES)
  .flatMap(([canonical, aliases]) => {
    // A case-sensitive name matches its CANONICAL spelling only. Matching its
    // lowercase alias case-sensitively is the same as not guarding it at all:
    // "we had to go to production" would credit the candidate with Go.
    const usable = CASE_SENSITIVE.has(canonical) ? [canonical] : aliases;
    return usable.map((alias) => ({ canonical, alias }));
  })
  .sort((a, b) => b.alias.length - a.alias.length)
  .map(({ canonical, alias }) => ({
    canonical,
    alias,
    weak: WEAK_ALIASES.has(alias.toLowerCase()),
    regex: new RegExp(aliasPattern(alias) + (alias.toLowerCase() === 'rest' ? ORDINARY_REST : ''), CASE_SENSITIVE.has(canonical) ? 'g' : 'gi'),
  }));

function lexiconMatches(source) {
  const found = new Map(); // canonical -> first index
  // Character ranges already claimed by a longer name. "Tailwind CSS" consumes its
  // own text so the "CSS" matcher, tried afterwards, finds nothing left there —
  // otherwise one framework silently credits two technologies.
  const claimed = [];
  const overlaps = (start, end) => claimed.some(([s, e]) => start < e && end > s);

  for (const matcher of MATCHERS) {
    matcher.regex.lastIndex = 0;
    let match;
    while ((match = matcher.regex.exec(source)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (match[0].length === 0) { matcher.regex.lastIndex += 1; continue; }
      if (overlaps(start, end)) continue;
      // A weak alias ("node", "rest", "canvas") only counts when nothing stronger
      // already recorded the same technology.
      if (matcher.weak && found.has(matcher.canonical)) continue;
      claimed.push([start, end]);
      if (!found.has(matcher.canonical) || start < found.get(matcher.canonical)) {
        found.set(matcher.canonical, start);
      }
    }
  }
  return { found, claimed };
}

/**
 * Is this text a technology NAME: it holds one the lexicon knows and at most one other word ("Kafka", "Spring Boot", "Kafka
 * streams"), not a clause that merely mentions one ("integrated Kafka", "deployed on AWS"). The words that belong to a matched
 * alias do not count, so a multi-word alias is still one name.
 */
function isTechnologyName(text) {
  const source = String(text || '');
  const { claimed } = lexiconMatches(source);
  if (claimed.length === 0) return false;
  let rest = source;
  for (const [s, e] of [...claimed].sort((a, b) => b[0] - a[0])) rest = rest.slice(0, s) + ' ' + rest.slice(e);
  return rest.split(/[^A-Za-z0-9]+/).filter(Boolean).length <= 1 && claimed.length === 1;
}

/**
 * Technologies named anywhere in a piece of text.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {string[]} [opts.extraVocabulary]  the candidate's own skills list, so a
 *   tool this lexicon has never heard of is still recognised when they listed it
 * @returns {string[]} canonical names, in order of first appearance, deduplicated
 */
function extractTechnologies(text, { extraVocabulary = [] } = {}) {
  const source = String(text || '');
  if (!source.trim()) return [];

  const { found } = lexiconMatches(source);

  // The candidate's own vocabulary. Matched verbatim rather than through the
  // lexicon, because this is where anything niche or new shows up.
  for (const raw of Array.isArray(extraVocabulary) ? extraVocabulary : []) {
    const term = String(raw || '').trim();
    if (term.length < 2 || found.has(term)) continue;
    const re = new RegExp(aliasPattern(term.toLowerCase()), 'i');
    const at = source.search(re);
    if (at >= 0) found.set(term, at);
  }

  return [...found.entries()].sort((a, b) => a[1] - b[1]).map(([name]) => name);
}

// ── Concepts: what is NOT a tool ──────────────────────────────────────────────
//
// The lexicon above names concrete things a person installs, runs or calls: languages,
// frameworks, datastores, clouds, products. A requirement can also name a CONCEPT: an
// architecture, a practice, a method ("microservices", "test-driven development", "code
// review"). The screening engine reads the two differently (skillFamilies.isConceptTerm):
// a tool is either named in a role or it is not, and a resume that lists it in a skills line
// and never uses it has shown nothing; a concept is shown by describing the work, in whatever
// words the resume has for it ("split the monolith into independently deployable services"),
// so a keyword search that finds no spelling of it proves nothing.
//
// This is a vocabulary, not a guess. A term the engine has never heard of is treated as a
// tool (the stricter reading); only a term below, or a phrase that ENDS on one of the head
// nouns below, is a concept. Short on purpose: adding a word here moves its rules from
// "computed fail" to "the model reads the resume".
//
// The spellings skillFamilies already holds as concept families (microservices, SOA, DDD, TDD) are NOT repeated here: that
// file stays the one source, and isConceptTerm asks it first.
// Entries are written folded (lower case, punctuation as spaces, singular last word): see
// conceptKey.
const CONCEPT_TERMS = [
  'microservice architecture', 'event driven architecture', 'event sourcing', 'cqrs',
  'distributed system', 'system design', 'software architecture', 'api design',
  'behaviour driven development', 'behavior driven development', 'bdd',
  'ci cd', 'cicd', 'continuous integration', 'continuous delivery', 'continuous deployment',
  'code review', 'peer review', 'agile', 'scrum', 'devops', 'observability', 'monitoring',
  'infrastructure as code', 'object oriented programming', 'oop',
];
// A multi-word phrase ending on one of these names a way of working, not a product: "event
// driven architecture", "blue green deployment", "unit testing", "software design patterns".
const CONCEPT_HEADS = new Set([
  'architecture', 'design', 'pattern', 'practice', 'principle', 'methodology', 'approach',
  'review', 'testing', 'modelling', 'modeling', 'delivery', 'deployment',
]);

/** Lower case, anything but letters and digits as one space, last word singular: "Micro-services" -> "micro service". */
const conceptKey = (term) => {
  const t = String(term || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (t.length <= 3) return t;
  // -ies -> -y ("methodologies"), -ches/-shes/-sses -> drop "es" ("approaches"), then the plain -s rule.
  if (/ies$/.test(t)) return `${t.slice(0, -3)}y`;
  if (/(?:ch|sh|ss)es$/.test(t)) return t.slice(0, -2);
  return /[^s]s$/.test(t) ? t.slice(0, -1) : t;
};
const CONCEPT_KEYS = new Set(CONCEPT_TERMS.map(conceptKey));

/** Is this term something the lexicon above names (or does it contain one: "Kafka-based eventing")? */
const isKnownTechnology = (term) => extractTechnologies(String(term || '')).length > 0;

/** Is this term in the concept vocabulary, or a multi-word phrase ending on a concept head? */
const isConceptVocabulary = (term) => {
  const key = conceptKey(term);
  if (!key) return false;
  if (CONCEPT_KEYS.has(key)) return true;
  const words = key.split(' ');
  return words.length >= 2 && CONCEPT_HEADS.has(words[words.length - 1]);
};

module.exports = { extractTechnologies, isTechnologyName, TECHNOLOGIES, CONCEPT_TERMS, CONCEPT_HEADS, isKnownTechnology, isConceptVocabulary };
