'use strict';
// Client pool jobs are started by staff only, and the invitation e-mail names a company only when there is one.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.JWT_SECRET ||= 'ci';
const nodemailer = require('nodemailer');
let mail;
nodemailer.createTransport = () => ({ sendMail: async (message) => { mail = message; return { messageId: 'm1' }; } });
const { createJob } = require('./jobController');
const { sendJobOpportunityInvitationEmail } = require('../services/emailService');

test('a company account cannot create a client pool job', async () => {
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await createJob({ body: { title: 'QA', description: 'Test releases.', creationMode: 'client_pool' }, user: { role: 'spoc', companyId: 'c1' } }, res);
    assert.equal(res.code, 403);
    assert.match(res.body.error, /not available for company accounts/);
});

test('the invitation e-mail names the company of the job, or none', async () => {
    const invite = (companyName) => sendJobOpportunityInvitationEmail({ candidateName: 'Asha', candidateEmail: 'asha@example.com', jobTitle: 'QA', companyName, jobLink: 'https://example.com/jobs/1' });
    await invite('Example & Co');
    assert.match(mail.subject, /QA at Example & Co$/);
    assert.match(mail.html, /Example &amp; Co/);
    await invite(undefined);
    assert.match(mail.subject, /for you: QA$/);
    assert.doesNotMatch(mail.html + mail.text, /undefined|Company \/ Client/);
});
