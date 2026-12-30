'use strict';

// corroborated() must accept word forms: "Dockerized services and set up GitHub Actions" in a
// role is evidence for Docker, and matching whole words only would report "Docker / Kubernetes
// appears only in the skills list", which is false.
//
// These tests pin both halves: word forms count, and the word forms stay
// narrow enough that Java is never JavaScript and React is never "reacted".

const test = require('node:test');
const assert = require('node:assert/strict');

const { evaluatePredicate } = require('./predicates');
const { allowsWordForms } = require('./skillFamilies');
const { parseResume } = require('../ingestion/resumeParser');

const NOW = new Date(Date.UTC(2026, 8, 29));

const factsWith = (description, skills = []) => ({
    skills,
    work_experience: [{
        company: 'Acme',
        role: 'Backend Engineer',
        start_date: '2022-01',
        end_date: 'present',
        description,
    }],
    projects: [],
});

const corroborated = (skill, description, skills) => evaluatePredicate(
    { type: 'corroborated', in: 'work_experience', any_of: Array.isArray(skill) ? skill : [skill] },
    factsWith(description, skills),
    { now: NOW, verdictByRule: new Map() }
);

// [skill, role text, skills list, expected verdict, why]
const CASES = [
    // ── Word forms that must count ────────────────────────────────────────────
    ['Docker', 'Dockerized services and set up GitHub Actions.', ['Docker'], 'pass', 'ized (a whole sentence)'],
    ['Docker', 'Dockerised the build pipeline.', ['Docker'], 'pass', 'ised, British spelling'],
    ['Docker', 'Led the Dockerization of three legacy apps.', ['Docker'], 'pass', 'ization'],
    ['Docker', 'Led the Dockerisation of three legacy apps.', ['Docker'], 'pass', 'isation'],
    ['Docker', 'Spent a year Dockerizing the monolith.', ['Docker'], 'pass', 'izing'],
    ['Docker', 'Spent a year Dockerising the monolith.', ['Docker'], 'pass', 'ising'],
    ['Docker', 'Asked to Dockerize the API.', ['Docker'], 'pass', 'ize'],
    ['Docker', 'Asked to Dockerise the API.', ['Docker'], 'pass', 'ise'],
    ['Docker', 'DOCKERIZED every service.', ['Docker'], 'pass', 'case-insensitive'],
    ['Docker', 'Wrote Docker Compose files.', ['Docker'], 'pass', 'plain word, unchanged behaviour'],
    ['Docker', 'Worked with Docker daily.', [], 'pass', 'plain word, no skills list'],
    ['Docker', "Tuned Docker's overlay networking.", ['Docker'], 'pass', "'s"],
    ['Docker', 'Owned the Docker-based build farm.', ['Docker'], 'pass', '-based'],
    ['Kubernetes', 'Ran a Kubernetes-based platform.', ['Kubernetes'], 'pass', '-based'],
    ['Kubernetes', 'Built Kubernetes-driven autoscaling.', ['Kubernetes'], 'pass', '-driven'],
    ['Kubernetes', 'Wrote k8s manifests for the payments team.', ['Kubernetes'], 'pass', 'family member k8s'],
    ['Kubernetes', 'Kubernetes-managed workloads on EKS.', ['Kubernetes'], 'pass', 'hyphenated compound'],
    ['Kafka', 'Owned the Kafka-based ingestion path.', ['Kafka'], 'pass', '-based'],
    ['Kafka', 'Designed Kafka-driven order events.', ['Kafka'], 'pass', '-driven'],
    ['Kafka', 'Tuned the Kafka consumers.', ['Kafka'], 'pass', 'plain word'],
    ['Terraform', 'Terraformed the whole VPC layout.', ['Terraform'], 'pass', 'ed'],
    ['Terraform', 'Spent a quarter terraforming the estate.', ['Terraform'], 'pass', 'ing'],
    ['Terraform', 'Kept the Terraform modules current.', [], 'pass', 'plain word'],
    ['Ansible', 'Wrote Ansible-driven provisioning.', ['Ansible'], 'pass', '-driven'],
    ['Jenkins', 'Migrated the Jenkins pipelines.', ['Jenkins'], 'pass', 'plain word'],
    ['Prometheus', 'Shipped Prometheus-based alerting.', ['Prometheus'], 'pass', '-based'],
    ['Postgres', 'Tuned postgres-based reporting queries.', ['Postgres'], 'pass', 'family member, -based'],
    ['Docker', 'Containerised services with Podman.', ['Docker'], 'fail', 'containerization is not in the Docker family, so it is not evidence'],
    ['Docker', 'Containerized the checkout service.', ['Docker'], 'fail', 'same, American spelling'],

    // ── Look-alikes that must NOT count ───────────────────────────────────────
    ['Java', 'Built the storefront in JavaScript.', ['Java'], 'fail', 'Java is not JavaScript'],
    ['Java', 'Wrote Javascript for the checkout form.', ['Java'], 'fail', 'Java is not Javascript'],
    ['React', 'Wrote Reactive pipelines for events.', ['React'], 'fail', 'React is not Reactive'],
    ['React', 'Reacted quickly to production incidents.', ['React'], 'fail', 'wordlike skill takes no inflection'],
    ['React', 'Reacts to alerts within minutes.', ['React'], 'fail', 'wordlike skill takes no inflection'],
    ['Rust', 'Restored the Rusty old deploy scripts.', ['Rust'], 'fail', 'Rust is not Rusty'],
    ['Rust', 'Cleaned rusted build agents.', ['Rust'], 'fail', 'wordlike skill takes no inflection'],
    ['Spring', 'Worked with Springer Nature on the portal.', ['Spring'], 'fail', 'Spring is not Springer'],
    ['Spring', 'Ran a Spring cleanup of old tickets.', [], 'pass', 'the plain word still matches, as before'],
    ['Swift', 'Swiftly resolved incidents.', ['Swift'], 'fail', 'Swift is not swiftly'],
    ['Excel', 'She excels at incident response.', ['Excel'], 'fail', 'Excel is not "excels"'],
    ['Kafka', 'Read a Kafkaesque approvals process.', ['Kafka'], 'fail', 'not a whitelisted suffix'],
    ['Terraform', 'Worked with a Terraformer on the estate.', ['Terraform'], 'fail', 'er is not whitelisted'],
    ['Redis', 'Redistributed load across regions.', ['Redis'], 'fail', 'Redis is not Redistributed'],
    ['Python', 'Wrote Pythonic idioms in reviews.', ['Python'], 'fail', 'ic is not whitelisted'],
    ['Git', 'Migrated repos to GitLab.', ['Git'], 'fail', 'Git is under four characters, no word forms'],
    ['Docker', 'Wrote the Dockerfile linting rules.', ['Docker'], 'fail', 'file is not whitelisted'],

    // ── Ambiguous terms stay on the exact rule (skillFamilies stays authoritative) ─
    ['Go', 'Owned the go-live plan for the ERP.', ['SAP'], 'fail', 'Go must never match go-live'],
    ['Go', 'Anything that goes wrong pages me.', ['SAP'], 'fail', 'Go must never match goes'],
    ['Go', 'Going forward the team owns it.', ['SAP'], 'fail', 'Go must never match going'],
    ['Go', 'Wrote a Go-based ingestion tool.', ['SAP'], 'fail', 'ambiguous: no -based word form for Go'],
    ['Go', 'Rewrote the matching engine in Go.', ['Go'], 'pass', 'exact spelling, claimed'],
];

for (const [skill, text, skills, expected, why] of CASES) {
    test(`corroborated ${skill}: ${expected} for "${text}" (${why})`, () => {
        const out = corroborated(skill, text, skills);
        assert.equal(out.verdict, expected, out.detail);
    });
}

test('the table has at least thirty positive and negative cases', () => {
    assert.ok(CASES.length >= 30, `only ${CASES.length} cases`);
    assert.ok(CASES.filter((c) => c[3] === 'pass').length >= 15);
    assert.ok(CASES.filter((c) => c[3] === 'fail').length >= 15);
});

test('the pass message names the word form that was found', () => {
    const out = corroborated('Docker', 'Dockerized services.', ['Docker']);
    assert.equal(out.verdict, 'pass');
    assert.match(out.detail, /"Docker" is described in work_experience \(as "dockerized"\)/);
});

test('"appears only in the skills list" is never produced when a word form is in the role text', () => {
    for (const form of ['Dockerized', 'Dockerised', 'Dockerization', 'Dockerisation', 'Dockerizing', 'Dockerising', 'Dockerize', 'Dockerise']) {
        const out = corroborated(['Docker', 'Kubernetes'], `Team lead who ${form} services.`, ['Docker', 'Kubernetes']);
        assert.equal(out.verdict, 'pass', `${form}: ${out.detail}`);
        assert.doesNotMatch(out.detail, /only in the skills list/);
    }
});

test('a genuine skills-list-only claim still fails with the skills-list message', () => {
    const out = corroborated(['Docker', 'Kubernetes'], 'Built order APIs and wrote the runbooks.', ['Docker', 'Kubernetes']);
    assert.equal(out.verdict, 'fail');
    assert.match(out.detail, /appears only in the skills list/);
});

test('allowsWordForms: ambiguous, short and word-like terms are excluded', () => {
    for (const term of ['Docker', 'Kubernetes', 'Kafka', 'Terraform', 'Postgres', 'Prometheus']) {
        assert.equal(allowsWordForms(term), true, term);
    }
    // ambiguous list stays authoritative
    for (const term of ['Go', 'R', 'C#', 'C++', '.NET', 'Node', 'Helm', 'Express', 'Lambda', 'Aurora', 'TS']) {
        assert.equal(allowsWordForms(term), false, term);
    }
    // under four characters
    for (const term of ['Git', 'SQL', 'AWS', 'Vue', 'EKS']) {
        assert.equal(allowsWordForms(term), false, term);
    }
    // ordinary English words that are also skill names
    for (const term of ['React', 'Rust', 'Spring', 'Swift', 'Excel', 'Spark', 'Flask']) {
        assert.equal(allowsWordForms(term), false, term);
    }
});

// ── A whole fixture resume, through the app's own deterministic parser ─────────

const ANANYA = `Ananya Fictowala
Backend Developer | Node.js, MongoDB, AWS
Chandigarh, India | ananya.fictowala@example.com | +91 90000 00013 | github.com/ananyag

PROFESSIONAL SUMMARY
Backend developer with 4 years of experience building APIs with Node.js and Express, mainly for startup products.
Hands-on with MongoDB, Redis, Docker and AWS. Currently learning Python (FastAPI) and system design to move
into larger-scale backend roles.

TECHNICAL SKILLS
Languages: JavaScript, TypeScript, Python (learning)
Backend: Node.js, Express.js, NestJS, FastAPI (personal project), REST, GraphQL
Databases: MongoDB, PostgreSQL (basic), Redis
Tools: Docker, AWS (Lambda, EC2, S3), GitHub Actions, Postman, Jest

WORK EXPERIENCE
Software Engineer – Backend | Snackorin (food delivery startup)
Chandigarh | Nov 2022 – Present
• Built Node.js/NestJS APIs for order tracking and restaurant onboarding.
• Added Redis caching for menu APIs and BullMQ queues for notifications.
• Dockerized services and set up GitHub Actions for tests and deploys to AWS EC2.

Junior Backend Developer | Pixelorin Studio (agency)
Udaipur | Jul 2021 – Oct 2022
• Developed Express.js APIs and MongoDB schemas for client web apps.
• Wrote AWS Lambda functions for image processing.

PROJECTS
Shared Bills API — FastAPI + PostgreSQL side project with JWT auth, deployed on Render.
Message Board — Socket.io real-time chat with MongoDB and Redis pub/sub.

EDUCATION
B.Tech, Computer Science — Tarangini State University | 2017 – 2021 | 7.7/10
`;

test('a resume whose role says "Dockerized" passes the Docker / Kubernetes rule with a truthful message', () => {
    const facts = parseResume(ANANYA);
    const r5 = { type: 'corroborated', in: 'work_experience', any_of: ['Docker', 'Kubernetes'] };
    const out = evaluatePredicate(r5, facts, { now: NOW, verdictByRule: new Map() });
    assert.equal(out.verdict, 'pass', out.detail);
    assert.doesNotMatch(out.detail, /only in the skills list/);
    assert.match(out.detail, /dockerized/);
});

test('the same resume still fails the streaming rule because nothing in the roles describes it', () => {
    const facts = parseResume(ANANYA);
    const r4 = { type: 'corroborated', in: 'work_experience', any_of: ['Kafka', 'Pulsar', 'Kinesis', 'RabbitMQ', 'NATS'] };
    const out = evaluatePredicate(r4, facts, { now: NOW, verdictByRule: new Map() });
    assert.equal(out.verdict, 'fail');
    assert.match(out.detail, /No work_experience entry describes/);
});
