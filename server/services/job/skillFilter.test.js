/**
 * The fixture is a 65-item list as a model returned it. The filter has to cut that down
 * to something a recruiter would recognise as a skill list.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { cleanSkills, inspectSkill } = require('./skillFilter');

// The full list for an "AI Engineer, LLM Applications (Mid-Level)" job.
const REAL_BLOATED_LIST = [
  'Python', 'FastAPI', 'Docker', 'Kubernetes', 'AWS EKS', 'LangChain', 'LlamaIndex',
  'DSPy', 'Pinecone', 'Weaviate', 'pgvector', 'PyTorch', 'TensorFlow', 'Hugging Face',
  'SQL', 'PostgreSQL', 'Git', 'CI/CD', 'pytest', 'asyncio', 'type hints', 'RAG',
  'vector databases', 'embedding models', 'chunking', 'hybrid search', 're-ranking',
  'model evaluation', 'prompt engineering', 'LLM-as-judge', 'guardrails',
  'PII redaction', 'structured output validation', 'fallback behaviour',
  'latency optimization', 'token cost optimization', 'unit economics', 'vLLM', 'TGI',
  'Triton Inference Server', 'Ray Serve', 'MLflow', 'Weights & Biases', 'Kubeflow',
  'Airflow', 'Prefect', 'multi-agent systems', 'tool-calling', 'function-calling APIs',
  'OCR', 'layout parsing',
];

test('the 65-item list collapses to something a recruiter would recognise', () => {
  const { skills, dropped } = cleanSkills(REAL_BLOATED_LIST);

  assert.ok(skills.length <= 20, `expected <=20, got ${skills.length}`);
  assert.ok(skills.length >= 8, `filter is too aggressive: only ${skills.length} survived`);

  // The genuinely named technologies must survive.
  for (const keep of ['Python', 'FastAPI', 'Docker', 'Kubernetes', 'LangChain', 'PostgreSQL', 'PyTorch']) {
    assert.ok(skills.includes(keep), `dropped a real skill: ${keep}`);
  }

  // Duties and abstractions must not survive.
  const droppedValues = dropped.map((d) => d.value);
  for (const junk of ['type hints', 'unit economics', 'latency optimization', 'model evaluation', 'chunking', 'fallback behaviour', 'structured output validation']) {
    assert.ok(droppedValues.includes(junk), `kept a non-skill: ${junk}`);
    assert.ok(!skills.includes(junk), `kept a non-skill: ${junk}`);
  }
});

test('responsibilities phrased as duties are dropped', () => {
  const { skills } = cleanSkills([
    'Owning the retrieval-augmented generation stack',
    'Mentoring junior engineers',
    'Collaborating with product teams',
    'Driving technical decisions',
    'Python',
  ]);
  assert.deepEqual(skills, ['Python']);
});

test('a whole sentence is never a skill', () => {
  const { skills } = cleanSkills([
    'Experience building and deploying production-grade services at scale.',
    'Go',
  ]);
  assert.deepEqual(skills, ['Go']);
});

test('trailing qualifiers are stripped rather than the skill discarded', () => {
  const { skills } = cleanSkills(['insurance domain', 'Kafka experience', 'banking domain']);
  assert.deepEqual(skills, ['insurance', 'Kafka', 'banking']);
});

test('duplicates differing only by case or punctuation collapse to one', () => {
  const { skills } = cleanSkills(['Node.js', 'node js', 'NodeJS', 'PostgreSQL', 'postgresql']);
  assert.deepEqual(skills, ['Node.js', 'PostgreSQL']);
});

test('names that look like activities but are real products survive', () => {
  const { skills } = cleanSkills(['Spring Boot', 'Elasticsearch']);
  assert.deepEqual(skills, ['Spring Boot', 'Elasticsearch']);
});

test('the cap keeps the head of the list, and reports what it cut', () => {
  const many = Array.from({ length: 30 }, (_, i) => `Tech${i}`);
  const { skills, dropped } = cleanSkills(many, { cap: 5 });
  assert.deepEqual(skills, ['Tech0', 'Tech1', 'Tech2', 'Tech3', 'Tech4']);
  assert.equal(dropped.filter((d) => d.reason === 'over-cap').length, 25);
});

test('exclude prevents a preferred skill from repeating a required one', () => {
  const required = cleanSkills(['Python', 'Docker']);
  const keys = new Set(required.skills.map((s) => s.toLowerCase().replace(/[^a-z0-9+#]/g, '')));
  const preferred = cleanSkills(['Docker', 'Terraform'], { exclude: keys });
  assert.deepEqual(preferred.skills, ['Terraform']);
});

test('every rejection carries a reason, so the drop is auditable', () => {
  assert.equal(inspectSkill('Owning the stack').reason, 'duty-verb');
  assert.equal(inspectSkill('latency optimization').reason, 'activity-noun');
  assert.equal(inspectSkill('chunking').reason, 'gerund');
  // "prompt engineering" is in GENAI_CAPABILITIES (skillFilter.js): it is a
  // named skill people put on a resume, not a duty phrase like "chunking".
  assert.equal(inspectSkill('prompt engineering').ok, true);
  assert.equal(inspectSkill('type hints').reason, 'not-a-skill');
  assert.equal(inspectSkill('a b c d e f').reason, 'too-long');
  assert.equal(inspectSkill('Python, Go and Rust').reason, 'clause');
});

test('a good short list passes through untouched', () => {
  const input = ['Java', 'Go', 'PostgreSQL', 'Kafka'];
  assert.deepEqual(cleanSkills(input).skills, input);
});

// ── Named business capabilities survive the shape rules ───────────────────────
//
// The structural rules judge a phrase by its head word: -ing is an activity,
// -ment is an abstraction. Right for "chunking" and "stakeholder management",
// wrong for the names of enterprise software modules, which are overwhelmingly
// built from exactly those endings. "Workflow management" and "business process
// mapping" are requirements a product-manager description really states.

test('named business capabilities are kept', () => {
  const { skills } = cleanSkills(
    ['Workflow Management', 'Business Process Mapping', 'Credit Management', 'Data Visualization'],
    { cap: 20 }
  );
  for (const kept of ['Workflow Management', 'Business Process Mapping', 'Credit Management', 'Data Visualization']) {
    assert.ok(skills.includes(kept), `${kept} must survive the shape rules`);
  }
});

test('soft skills sharing those endings still lose', () => {
  // The allow-list must not become a hole for the blocklist: these end -ment too.
  const { skills, dropped } = cleanSkills(
    ['stakeholder management', 'time management', 'communication skills', 'chunking'],
    { cap: 20 }
  );
  assert.equal(skills.length, 0, 'none of these are skills');
  assert.equal(dropped.length, 4);
});

test('a bare activity word is still not a capability', () => {
  // Only multi-word phrases are listed, so "management" alone stays meaningless.
  const { skills } = cleanSkills(['management', 'mapping'], { cap: 20 });
  assert.equal(skills.length, 0);
});
