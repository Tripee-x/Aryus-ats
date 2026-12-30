/**
 * Runs one send and says what became of it, for an answer that tells the user whether
 * to pass a password on themselves. Never throws: the account is saved either way.
 *
 * @param {string} label  names the action in the log
 * @param {() => Promise<object|null>} send  resolves as emailService.sendEmail does
 */
async function mailOutcome(label, send) {
    try {
        const result = await send();
        if (result && !result.suppressed) return { emailSent: true, mailError: null };
        return { emailSent: false, mailError: result ? 'The demo does not send emails.' : 'No email was sent.' };
    } catch (err) {
        console.error(`${label} email failed:`, err.message);
        return { emailSent: false, mailError: err.message };
    }
}

module.exports = { mailOutcome };
