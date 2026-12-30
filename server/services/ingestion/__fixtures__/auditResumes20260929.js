/**
 * Five resumes as pdftotext read them from their PDFs. The people are fictional; the
 * contact line is an example.com placeholder (and a profile-link line is dropped) so no
 * real-looking address or phone number lives in the repo. Everything else is byte-for-byte
 * what the parser sees, because years of experience are easy to misread in exactly this
 * text: four of the five state a total in their summary that their own role dates do not
 * add up to.
 */

'use strict';

module.exports = {
    rohan: `Rohan Fablewala
Senior Backend Engineer | Python, Distributed Systems, Event-Driven Architecture
Nagpur, India | rohan@example.com | +91 00000 00000

PROFESSIONAL SUMMARY
Backend engineer with 9 years of experience designing and operating high-throughput microservices in Python
(FastAPI, Django) and Node.js. Built Kafka-based event pipelines processing 25M+ events/day, designed polyglot
data layers across PostgreSQL, MongoDB and Cassandra, and ran services on Kubernetes at 99.95% availability.
Currently leads a team of 6 engineers and drives system design reviews and engineering standards.

TECHNICAL SKILLS
Languages: Python, JavaScript/TypeScript (Node.js), Go (working), SQL
Frameworks: FastAPI, Django, Django REST Framework, Express.js, Celery, Pydantic, SQLAlchemy
Messaging & Streaming: Apache Kafka, Kafka Connect, Schema Registry (Avro), RabbitMQ
Databases: PostgreSQL, MongoDB, Apache Cassandra, Redis, Elasticsearch
DevOps & Cloud: Docker, Kubernetes, Helm, AWS (EKS, RDS, S3, SQS), Terraform, GitHub Actions, Jenkins,
ArgoCD
Observability: Prometheus, Grafana, OpenTelemetry, Jaeger, ELK Stack, Sentry
Practices: Microservices, REST API design, CQRS, Saga pattern, TDD, Pytest, system design, code review,
mentoring

WORK EXPERIENCE
Staff / Senior Backend Engineer | Kiravolt Commerce (Series C, B2B retail platform)
Nagpur | Nov 2021 – Present
• Led redesign of the monolithic order service into 9 FastAPI microservices communicating over Kafka; reduced
  p99 checkout latency from 1.6s to 290ms.
• Designed Kafka event backbone (36 topics, 2 clusters) handling 25M+ events/day with exactly-once semantics for
  payment and inventory events.
• Moved inventory time-series and audit logs from PostgreSQL to Cassandra, cutting write latency by 70% and
  storage cost by 35%.
• Introduced Redis read-through caching and rate limiting for catalog APIs, lowering database load by 60% during
  10x sale-day traffic spikes.
• Owned Kubernetes deployment strategy (Helm, HPA, canary releases via ArgoCD); maintained 99.95% availability
  over 24 months.
• Built GitHub Actions CI/CD with contract tests and automated rollbacks; deploy frequency grew from weekly to 30+
  times/day.
• Mentor 6 engineers (2 promoted to SDE-2); run weekly system design reviews and authored the team's API design
  guidelines.
Senior Software Engineer | Paylorin Technologies (fintech)
Indore | Aug 2018 – Oct 2021
• Built Django REST APIs for merchant onboarding and settlements serving 90K merchants and 5K requests/sec at
  peak.
• Implemented event-driven reconciliation using Kafka and Celery, reducing settlement mismatches by 92%.
• Designed MongoDB schemas for KYC documents and PostgreSQL partitioning for 2B-row ledger tables.
• Containerized 20+ services with Docker and led migration from EC2 VMs to Kubernetes (EKS).
• Led on-call rotation and incident postmortems; cut mean time to recovery from 48 to 12 minutes.

Software Engineer | Tessorin Labs
Indore | Jul 2016 – Jul 2018
• Developed Node.js and Python backend services for a logistics tracking product; built Jenkins pipelines for
  automated testing.
• Wrote PostgreSQL query optimizations and indexes that reduced report generation time from 40s to 3s.

PROJECTS
stream-rewind (open source, 500+ GitHub stars) — Python CLI to replay and filter Kafka topics for debugging and
backfills.

EDUCATION
\fB.Tech, Computer Science and Engineering — Vellanki Institute of Technology, Nagpur | 2012 – 2016 | CGPA
7.9/10

CERTIFICATIONS
Certified Kubernetes Application Developer (CKAD) — CNCF, 2023
Confluent Certified Developer for Apache Kafka — 2022
\f`,
    sneha: `Sneha Samplekar
Senior Software Engineer — Backend (Python / Django)
Jaipur, India | sneha@example.com | +91 00000 00000

PROFESSIONAL SUMMARY
Senior backend engineer with 7 years of experience building REST APIs and services with Python and Django.
Experienced with PostgreSQL, MongoDB, Redis and Docker, and has recently worked on Kafka-based integrations
and Kubernetes deployments. Comfortable owning features end-to-end and working closely with product and QA
teams.

TECHNICAL SKILLS
Languages: Python, SQL, JavaScript (basic Node.js)
Frameworks: Django, Django REST Framework, Flask, FastAPI (1 project), Celery
Messaging: RabbitMQ, Apache Kafka
Databases: PostgreSQL, MySQL, MongoDB, Redis
DevOps: Docker, Kubernetes (basic), GitLab CI/CD, AWS (EC2, S3, RDS), Nginx
Testing: Pytest, unittest, Postman

WORK EXPERIENCE
Senior Software Engineer | Medorvia Health Systems
Jaipur | Apr 2022 – Present
• Own the appointment and billing microservices (Django REST Framework) used by 220+ clinics.
• Built a Kafka consumer service to sync lab results from partner systems, replacing a nightly batch job.
• Added Redis caching for doctor availability lookups, reducing average API response time by around 40%.
• Containerized services with Docker and worked with DevOps to move them to Kubernetes.
• Review pull requests and onboard new joiners on the team's codebase and conventions.

Software Engineer | Brightlorn EdTech
Jaipur | Oct 2019 – Mar 2022
• Developed Django APIs for course enrollment, payments and student dashboards.
• Used Celery with RabbitMQ for email notifications and report generation.
• Designed MongoDB collections for student activity tracking.
• Set up GitLab CI pipelines for linting, tests and staging deploys.

Associate Software Engineer | Corvanth Solutions
Bhopal | Jul 2017 – Sep 2019
• Built internal tools in Python and Flask; wrote SQL reports on PostgreSQL and MySQL.
• Fixed production bugs and wrote unit tests to improve coverage from 35% to 70%.

EDUCATION
B.E., Information Technology — Sarayan University (Meridell College of Engineering) | 2013 – 2017 | 8.2/10

CERTIFICATIONS
AWS Certified Developer – Associate, 2024
\f`,
    vikram: `Vikram Mythanpur
Lead Software Engineer | Java, Spring Boot, Kafka, Cloud-Native Systems
Coimbatore, India | vikram@example.com | +91 00000 00000

PROFESSIONAL SUMMARY
Lead engineer with 10 years in backend development using Java and Spring Boot. Deep experience with Kafka
streaming, Cassandra, and Kubernetes-based microservices in telecom and banking. Uses Python for scripting and
data tooling. Looking to work on large-scale distributed systems.

TECHNICAL SKILLS
Languages: Java 8/11/17, Kotlin, Python (scripting, automation), SQL
Frameworks: Spring Boot, Spring Cloud, Hibernate/JPA, Kafka Streams, gRPC
Data: Apache Cassandra, PostgreSQL, Oracle, Redis, Hazelcast
Infrastructure: Docker, Kubernetes, OpenShift, Jenkins, Maven, Gradle, Azure
Concepts: Microservices, distributed caching, CAP theorem, event sourcing, resilience patterns (circuit breaker,
bulkhead)

WORK EXPERIENCE
Lead Software Engineer | Telvorin Networks
Coimbatore | Sep 2020 – Present
• Lead an 8-member team building Spring Boot microservices for real-time subscriber usage tracking (18K
  events/sec).
• Designed Kafka Streams pipelines for rating and charging; stored usage records in a 10-node Cassandra cluster.
• Drove migration of 26 services to Kubernetes on OpenShift with Jenkins pipelines and blue-green deployments.
• Wrote Python scripts for log analysis and Cassandra data repair jobs.

Senior Software Engineer | Quillbank Digital Services
Nagpur | Jun 2017 – Aug 2020
• Built REST APIs in Spring Boot for core banking integrations and UPI transaction status.
• Implemented Redis and Hazelcast caching layers; tuned Oracle and PostgreSQL queries.
• Introduced circuit breakers with Resilience4j, reducing cascading failures during partner outages.

Software Engineer | Sysorin Infotech
Mysuru | Jul 2014 – May 2017
• Developed Java EE applications and SOAP/REST services for insurance clients.

EDUCATION
B.Tech, Electronics and Communication Engineering — Marudham College of Engineering, Mysuru | 2010 – 2014

CERTIFICATIONS
Oracle Certified Professional, Java SE 11 Developer
\f`,
    ananya: `Ananya Fictowala
Backend Developer | Node.js, MongoDB, AWS
Chandigarh, India | ananya@example.com | +91 00000 00000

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
\f`,
    karan: `Karan Exampuri
Software Engineer | Full Stack Developer
Raipur, India | karan@example.com | +91 00000 00000

PROFESSIONAL SUMMARY
Passionate and hardworking software engineer with 2 years of experience. Quick learner, team player, and eager to
work on Python, Django, FastAPI, Node.js, Kafka, Cassandra, MongoDB, PostgreSQL, Redis, Docker, Kubernetes,
CI/CD, microservices and distributed systems.

TECHNICAL SKILLS
Skills: Python, Django, FastAPI, Node.js, Kafka, Cassandra, MongoDB, PostgreSQL, Redis, Docker, Kubernetes,
Jenkins, GitHub Actions, GitLab CI/CD, Microservices, Distributed Systems, System Design, REST APIs, React,
HTML, CSS, Bootstrap, jQuery, WordPress, MS Excel
Soft Skills: Communication, leadership, teamwork, time management

WORK EXPERIENCE
Software Developer | Webquill Digital Solutions
Raipur | Oct 2023 – Present
• Working on websites for clients using React and WordPress.
• Fixed UI bugs and made pages responsive.
• Helped the team with backend tasks when needed.

Web Development Intern | Nexorin Infotech
Raipur | Jan 2023 – Jul 2023
• Made landing pages using HTML, CSS and Bootstrap.
• Learned Git and basic Python.

PROJECTS
Shopping List App — Made a shopping list app using React and Firebase.
Train Times App — Used a timetable API to show trains for any station.

EDUCATION
BCA — Ashvara Technical University (affiliated college) | 2019 – 2022 | 64%

CERTIFICATIONS
Python for Everybody — Coursera
Docker and Kubernetes — Udemy (in progress)
\f`,
};
