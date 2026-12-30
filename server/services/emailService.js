const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const { formatInterviewScheduleDisplay, calculateDurationMinutes } = require('../utils/interviewTimeUtils');
const { isDemoMode } = require('./demo/config');

const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173';
const LOGO_URL   = process.env.PUBLIC_LOGO_URL || `${CLIENT_URL}/ats-logo.png`;

const getLogoFile = () => {
    const candidates = [
        path.join(__dirname, '../client/src/assets/ats-logo.png'),
        path.join(__dirname, '../../client/src/assets/ats-logo.png'),
        path.join(__dirname, '../client/public/ats-logo.png'),
        path.join(__dirname, '../../client/public/ats-logo.png')
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
};

const getLogoSrc = (customLogoUrl) => {
    if (customLogoUrl) return customLogoUrl;
    if (process.env.PUBLIC_LOGO_URL) return process.env.PUBLIC_LOGO_URL;
    if (getLogoFile()) return 'cid:ats_logo';
    return LOGO_URL;
};

const BRAND = {
    name:        process.env.MAIL_BRAND_NAME || 'Ats',
    navy:        '#0B1C3E',
    navyHover:   '#07142D',
    navyLight:   '#0D2352',
    green:       '#16734D',
    greenDark:   '#0C5136',
    greenBg:     '#EAF5EC',
    greenBorder: '#D1E7D6',
    success:     '#16734D',
    successDark: '#0C5136',
    successBg:   '#EAF5EC',
    danger:      '#DC2626',
    dangerDark:  '#991B1B',
    dangerBg:    '#FEF2F2',
    warning:     '#D97706',
    warningDark: '#92400E',
    warningBg:   '#FFFBEB',
    dark:        '#0B1C3E',
    body:        '#334155',
    muted:       '#64748B',
    lightMuted:  '#94A3B8',
    border:      '#E8EDF2',
    cardBorder:  '#E5EAF0',
    cardBg:      '#FFFFFF',
    bg:          '#F8FAFB',
    subtleBg:    '#F8FAFC'
};

let transporterPromise = null;

const truthy = (value) => ['true', '1', 'yes'].includes(String(value || '').toLowerCase());
const isEmailTestingMode = () => truthy(process.env.EMAIL_TESTING_MODE || process.env.EMAIL_TESTING || process.env.TESTING_EMAILS);

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

const getSmtpPort = () => Number(process.env.SMTP_PORT || 587);
const getSmtpSecure = () => process.env.SMTP_SECURE ? truthy(process.env.SMTP_SECURE) : getSmtpPort() === 465;

const stripHtml = (html = '') => String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const isConfigured = (val) => Boolean(val && !String(val).includes('your_') && !String(val).includes('your-') && !String(val).includes('here'));

const createTransporter = async () => {
    if (isConfigured(process.env.SMTP_USER) && isConfigured(process.env.SMTP_PASS)) {
        return nodemailer.createTransport({
            host: process.env.SMTP_HOST || 'smtp.gmail.com',
            port: getSmtpPort(),
            secure: getSmtpSecure(),
            auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        });
    }
    // The test suite never opens a connection.
    if (process.env.NODE_ENV === 'test') return nodemailer.createTransport({ jsonTransport: true });
    console.log('[EmailService] SMTP credentials not configured or placeholder detected — using Ethereal test mailer fallback.');
    const testAccount = await nodemailer.createTestAccount();
    return nodemailer.createTransport({
        host: 'smtp.ethereal.email',
        port: 587,
        secure: false,
        auth: { user: testAccount.user, pass: testAccount.pass }
    });
};

const getTransporter = async () => {
    if (!transporterPromise) transporterPromise = createTransporter();
    return transporterPromise;
};

const getFromAddress = () => {
    const fromName  = process.env.SMTP_FROM_NAME  || process.env.MAIL_BRAND_NAME || BRAND.name;
    const fromEmail = process.env.SMTP_FROM_EMAIL || process.env.MAIL_FROM        || process.env.SMTP_USER || 'no-reply@example.com';
    return `"${fromName.replace(/"/g, '\\"')}" <${fromEmail}>`;
};

// ─── Shared helpers ────────────────────────────────────────────────────────────

const formatInfoCardValue = (value) => {
    if (value === null || value === undefined) return '';
    const str = String(value);
    // If value already contains structured HTML like <a>, <ul>, <div>, <span>, or <br>, allow safe rendering
    if (/<(a|ul|ol|li|div|span|strong|em|p|br)[\s>]/i.test(str)) {
        return str;
    }
    // Otherwise escape and convert newlines to <br/>
    return str
        .split('\n')
        .map(line => escapeHtml(line))
        .join('<br style="line-height:1.6;" />');
};

const infoCard = (rows) => {
    if (!rows || !rows.length) return '';
    const filtered = rows.filter(r => r && r[1]);
    if (!filtered.length) return '';
    const cells = filtered
        .map(([label, value], i) => `
            <tr>
                <td style="padding:12px 0;${i < filtered.length - 1 ? 'border-bottom:1px solid #EEF2F6;' : ''}font-size:11.5px;color:#64748B;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;width:36%;vertical-align:top;">
                    ${escapeHtml(label)}
                </td>
                <td style="padding:12px 0 12px 14px;${i < filtered.length - 1 ? 'border-bottom:1px solid #EEF2F6;' : ''}font-size:13.5px;color:#0B1C3E;font-weight:600;line-height:1.6;vertical-align:top;">
                    ${formatInfoCardValue(value)}
                </td>
            </tr>`).join('');
    return `
        <div style="background:#F8FAFC;border:1px solid #EEF2F6;border-radius:16px;padding:4px 18px;margin:22px 0;">
            <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                <tbody>${cells}</tbody>
            </table>
        </div>`;
};

// variant: 'info' | 'warning' | 'danger' | 'neutral'
const alertBlock = (heading, lines, variant = 'info') => {
    const styles = {
        info:    { bg: '#F8FAFC', border: '#E2E8F0', headingColor: '#0B1C3E', textColor: '#334155' },
        warning: { bg: '#FFFBEB', border: '#FEF3C7', headingColor: '#92400E', textColor: '#78350F' },
        danger:  { bg: '#FEF2F2', border: '#FEE2E2', headingColor: '#991B1B', textColor: '#7F1D1D' },
        neutral: { bg: '#F8FAFB', border: '#E8EDF2', headingColor: '#0B1C3E', textColor: '#475569' }
    };
    const s = styles[variant] || styles.info;
    const listItems = (lines || [])
        .map(l => `<li style="font-size:13px;line-height:1.7;color:${s.textColor};margin-bottom:4px;">${l}</li>`)
        .join('');
    return `
    <div style="background:${s.bg};border:1px solid ${s.border};border-radius:14px;padding:16px 18px;margin-bottom:20px;">
        <p style="margin:0 0 8px;font-size:13px;font-weight:700;color:${s.headingColor};letter-spacing:-0.2px;">${escapeHtml(heading)}</p>
        <ul style="margin:0;padding-left:18px;">${listItems}</ul>
    </div>`;
};

// ─── Master template ───────────────────────────────────────────────────────────

const renderEmailTemplate = ({
    eyebrow,
    title,
    intro,
    body = '',
    rows = [],
    ctaLabel,
    ctaText,
    ctaUrl,
    ctaNote = 'Please proceed only when you are ready.',
    showRawUrl = true,
    note,
    tone = 'indigo',
    logoUrl
}) => {
    const buttonLabel = ctaLabel || ctaText;
    const testingMode = isEmailTestingMode();
    const activeLogoSrc = getLogoSrc(logoUrl);

    // Color tones matching the clean landing page palette
    let btnBg = BRAND.navyLight;
    let pillBg = BRAND.greenBg;
    let pillColor = BRAND.greenDark;

    if (tone === 'success' || tone === 'emerald') {
        btnBg = BRAND.green;
        pillBg = BRAND.greenBg;
        pillColor = BRAND.greenDark;
    } else if (tone === 'amber' || tone === 'warning') {
        btnBg = BRAND.warning;
        pillBg = BRAND.warningBg;
        pillColor = BRAND.warningDark;
    } else if (tone === 'rose' || tone === 'danger') {
        btnBg = BRAND.danger;
        pillBg = BRAND.dangerBg;
        pillColor = BRAND.dangerDark;
    }

    return `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="color-scheme" content="light">
    <meta name="supported-color-schemes" content="light">
    <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:#F8FAFB;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#334155;-webkit-font-smoothing:antialiased;">

<!-- Preheader (invisible in body, visible in inbox preview) -->
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#F8FAFB;">${escapeHtml(intro)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>

<!-- Canvas wrapper -->
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F8FAFB;padding:40px 16px;">
  <tr>
    <td align="center">
      <!-- Main Elegant Card -->
      <table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:580px;background:#FFFFFF;border-radius:20px;border:1px solid #E8EDF2;box-shadow:0 10px 30px rgba(11,28,62,0.04);overflow:hidden;">

        <!-- Brand Header Bar -->
        <tr>
          <td style="padding:28px 36px 20px;border-bottom:1px solid #F1F5F9;">
            <table width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="vertical-align:middle;">
                  <img src="${activeLogoSrc}" alt="${escapeHtml(BRAND.name)}" width="156" height="47" style="display:block;width:156px;max-width:100%;height:auto;border:0;outline:none;text-decoration:none;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:18px;font-weight:800;color:#0B1C3E;" />
                </td>
                ${eyebrow ? `
                <td align="right" style="vertical-align:middle;">
                  <span style="display:inline-block;padding:6px 14px;border-radius:999px;background:${pillBg};color:${pillColor};font-size:11px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;">
                    ${escapeHtml(eyebrow)}
                  </span>
                </td>` : ''}
              </tr>
            </table>
          </td>
        </tr>

        <!-- Card Content -->
        <tr>
          <td style="padding:34px 36px;">
            ${testingMode ? `
            <div style="margin-bottom:24px;background:#FFFBEB;border:1px solid #FEF3C7;border-radius:12px;padding:12px 16px;color:#92400E;font-size:12.5px;font-weight:600;">
              &#9888; Testing mail — please ignore. EMAIL_TESTING_MODE is active.
            </div>` : ''}

            <!-- Headline -->
            <h1 style="margin:0 0 12px;font-size:23px;line-height:1.35;font-weight:700;color:#0B1C3E;letter-spacing:-0.5px;">
              ${escapeHtml(title)}
            </h1>

            <!-- Intro paragraph -->
            <p style="margin:0 0 20px;font-size:14.5px;line-height:1.65;color:#475569;">
              ${escapeHtml(intro)}
            </p>

            <!-- Custom body if provided -->
            ${body ? `<div style="color:#334155;font-size:14px;line-height:1.75;margin-bottom:20px;">${body}</div>` : ''}

            <!-- Info summary rows -->
            ${infoCard(rows)}

            <!-- CTA Action -->
            ${buttonLabel && ctaUrl ? `
            <div style="margin:28px 0 24px;">
              <table cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td>
                    <a href="${escapeHtml(ctaUrl)}" target="_blank" style="display:inline-block;background:${btnBg};color:#FFFFFF;text-decoration:none;padding:14px 28px;border-radius:10px;font-size:14px;font-weight:700;letter-spacing:-0.2px;box-shadow:0 4px 14px rgba(13,35,82,0.18);">
                      ${escapeHtml(buttonLabel)}
                    </a>
                  </td>
                </tr>
              </table>
              ${ctaNote ? `
              <p style="margin:10px 0 0;font-size:12.5px;color:#64748B;line-height:1.5;">
                ${escapeHtml(ctaNote)}
              </p>` : ''}
            </div>

            ${showRawUrl !== false ? `
            <div style="background:#F8FAFB;border:1px solid #EEF2F6;border-radius:12px;padding:14px 16px;margin:22px 0;">
              <p style="margin:0 0 6px;font-size:11.5px;color:#64748B;font-weight:500;">
                If the button above does not work, copy and paste this link into your browser:
              </p>
              <p style="margin:0;font-size:12px;line-height:1.6;color:#16734D;word-break:break-all;font-weight:500;">
                <a href="${escapeHtml(ctaUrl)}" style="color:#16734D;text-decoration:underline;">${escapeHtml(ctaUrl)}</a>
              </p>
            </div>` : ''}
            ` : ''}

            <!-- Note section -->
            ${note ? `
            <div style="background:#F8FAFB;border:1px solid #E8EDF2;border-radius:14px;padding:15px 18px;margin:22px 0;">
              <p style="margin:0;font-size:13px;line-height:1.65;color:#475569;">
                ${escapeHtml(note)}
              </p>
            </div>` : ''}

            <!-- Sign-off -->
            <p style="margin:26px 0 0;font-size:14px;line-height:1.7;color:#475569;">
              Best regards,<br>
              <strong style="color:#0B1C3E;font-weight:700;">${escapeHtml(BRAND.name)} Team</strong>
            </p>
          </td>
        </tr>

        <!-- Minimalist Footer -->
        <tr>
          <td style="padding:22px 36px 26px;background:#F8FAFB;border-top:1px solid #F1F5F9;text-align:center;">
            <p style="margin:0 0 6px;font-size:11.5px;line-height:1.6;color:#64748B;">
              This is an automated notification from ${escapeHtml(BRAND.name)}. Please do not reply directly to this email.
            </p>
            <p style="margin:0;font-size:11px;color:#94A3B8;">
              &copy; ${new Date().getFullYear()} ${escapeHtml(BRAND.name)}. All rights reserved.
            </p>
          </td>
        </tr>

      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
};

// ─── Calendar ICS Generator ───────────────────────────────────────────────────

const generateICS = ({ summary, description, location, start, end, durationMinutes = 60 }) => {
    if (!start) return null;
    const startDate = new Date(start);
    if (isNaN(startDate.getTime())) return null;

    let endDate = end ? new Date(end) : null;
    if (!endDate || isNaN(endDate.getTime())) {
        const mins = durationMinutes || 60;
        endDate = new Date(startDate.getTime() + mins * 60 * 1000);
    }
    const formatICSDate = (d) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    const nowStr = formatICSDate(new Date());
    const startStr = formatICSDate(startDate);
    const endStr = formatICSDate(endDate);

    const cleanText = (str) => String(str || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Ats//Interview Calendar Invite//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:REQUEST',
        'BEGIN:VEVENT',
        `UID:interview-${Date.now()}-${Math.random().toString(36).substring(2, 9)}@example.com`,
        `DTSTAMP:${nowStr}`,
        `DTSTART:${startStr}`,
        `DTEND:${endStr}`,
        `SUMMARY:${cleanText(summary)}`,
        `DESCRIPTION:${cleanText(description)}`,
        `LOCATION:${cleanText(location || 'Online Interview')}`,
        'STATUS:CONFIRMED',
        'SEQUENCE:0',
        'BEGIN:VALARM',
        'TRIGGER:-PT15M',
        'ACTION:DISPLAY',
        'DESCRIPTION:Reminder: Upcoming Interview Round',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR'
    ];

    return lines.join('\r\n');
};

// ─── Brevo API sender (for hosts that block SMTP ports) ───────────────────────

const sendViaBrevoApi = async (to, subject, htmlContent, textContent, adminCc, options = {}) => {
    const fromName  = process.env.SMTP_FROM_NAME  || process.env.MAIL_BRAND_NAME || BRAND.name;
    const fromEmail = process.env.SMTP_FROM_EMAIL || process.env.MAIL_FROM        || 'no-reply@example.com';

    const parseRecipients = (raw) => {
        if (!raw) return [];
        if (Array.isArray(raw)) return raw.map(e => ({ email: e.trim() })).filter(e => e.email);
        return String(raw).split(',').map(e => ({ email: e.trim() })).filter(e => e.email);
    };

    const payload = {
        sender:      { name: fromName, email: fromEmail },
        to:          parseRecipients(to),
        replyTo:     process.env.SMTP_REPLY_TO ? { email: process.env.SMTP_REPLY_TO } : undefined,
        subject,
        htmlContent,
        textContent: textContent || stripHtml(htmlContent) || subject
    };

    if (adminCc) {
        const ccList = parseRecipients(adminCc);
        if (ccList.length > 0) payload.cc = ccList;
    }

    if (options.attachments && options.attachments.length > 0) {
        payload.attachment = options.attachments.map(att => {
            let contentBase64 = '';
            if (att.content) {
                contentBase64 = Buffer.from(att.content).toString('base64');
            } else if (att.path && fs.existsSync(att.path)) {
                contentBase64 = fs.readFileSync(att.path).toString('base64');
            }
            return {
                name: att.filename,
                content: contentBase64
            };
        }).filter(a => a.content);
    }

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
            'accept':       'application/json',
            'api-key':      process.env.BREVO_API_KEY,
            'content-type': 'application/json'
        },
        body: JSON.stringify(payload)
    });

    if (!response.ok) {
        const err = await response.text();
        throw new Error(`Brevo API error ${response.status}: ${err}`);
    }

    const data = await response.json();
    console.log(`Email sent to ${to} via Brevo API: ${data.messageId}`);
    return data;
};

// ─── Send ──────────────────────────────────────────────────────────────────────

const sendEmail = async (to, subject, htmlContent, textContent, adminCc, options = {}) => {
    try {
        if (!to || typeof to !== 'string' || !to.trim()) {
            console.warn('[emailService] sendEmail skipped: No valid recipient email provided');
            return null;
        }

        // A demo visitor can type anyone's address, so nothing leaves the demo even
        // with a mail key configured. Skipped, not thrown: most mail here is a side
        // effect of a legitimate action. Routes whose whole purpose is to send
        // refuse up front instead (services/demo/guard.js).
        if (isDemoMode()) return { suppressed: true, messageId: null };

        const finalSubject = isEmailTestingMode() ? `[TESTING - PLEASE IGNORE] ${subject}` : subject;
        const finalText    = isEmailTestingMode()
            ? `Testing mail - please ignore.\n\n${textContent || stripHtml(htmlContent) || subject}`
            : textContent || stripHtml(htmlContent) || subject;

        // Auto-attach logo for CID reference if present in htmlContent
        const logoFile = getLogoFile();
        const attachments = [...(options.attachments || [])];
        if (logoFile && htmlContent && htmlContent.includes('cid:ats_logo')) {
            const hasLogoAtt = attachments.some(a => a.cid === 'ats_logo');
            if (!hasLogoAtt) {
                attachments.push({
                    filename: 'ats-logo.png',
                    path: logoFile,
                    cid: 'ats_logo'
                });
            }
        }

        if (process.env.BREVO_API_KEY) {
            return await sendViaBrevoApi(to, finalSubject, htmlContent, finalText, adminCc, { ...options, attachments });
        }

        const transporter = await getTransporter();
        const mailOptions = {
            from:    getFromAddress(),
            replyTo: process.env.SMTP_REPLY_TO || process.env.MAIL_REPLY_TO || process.env.SMTP_USER || undefined,
            to,
            cc:      adminCc || undefined,
            subject: finalSubject,
            html:    htmlContent,
            text:    finalText,
            ...(options.icalEvent ? { icalEvent: options.icalEvent } : {}),
            attachments
        };

        const info = await transporter.sendMail(mailOptions);
        console.log(`Email sent to ${to}: ${info.messageId}`);
        if (!process.env.SMTP_USER) console.log('Preview URL: %s', nodemailer.getTestMessageUrl(info));
        return info;
    } catch (error) {
        console.error('Error sending email:', error);
        throw error;
    }
};

// ─── Email functions ───────────────────────────────────────────────────────────

const sendInterviewAssignmentEmail = async (candidateName, candidateEmail, jobTitle, assignmentKey, hasVideoRound, completeBy) => {
    const interviewUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/interview/take/${assignmentKey}`;
    const subject = `You've been invited to interview for ${jobTitle}`;

    const deadlineStr = completeBy
        ? new Date(completeBy).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })
        : 'Within the assigned window';

    const body = `
        <p style="margin:0 0 20px;font-size:14.5px;line-height:1.7;color:#475569;">
            Congratulations on reaching the next step in our hiring process. Please review the instructions and assessment guidelines below before starting your interview.
        </p>

        <!-- Monitored Notice -->
        <div style="background:#F8FAFB;border:1px solid #E8EDF2;border-radius:14px;padding:16px 18px;margin-bottom:22px;">
            <p style="margin:0;font-size:13px;line-height:1.65;color:#334155;">
                <strong style="color:#0B1C3E;">Before you begin:</strong> This is a monitored assessment. Screen activity, webcam visibility, and assessment behavior may be reviewed as part of the hiring process.
            </p>
        </div>

        <!-- Guidelines Container -->
        <div style="background:#F8FAFC;border:1px solid #EEF2F6;border-radius:16px;padding:20px 22px;margin-bottom:20px;">
            <p style="margin:0 0 12px;font-size:11.5px;color:#16734D;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;">
                Assessment Guidelines &amp; Conduct
            </p>
            
            <p style="margin:0 0 6px;font-size:13.5px;font-weight:700;color:#0B1C3E;">Proctoring &amp; Verification</p>
            <p style="margin:0 0 14px;font-size:13px;line-height:1.65;color:#64748B;">
                Periodic snapshots from your screen and webcam are captured automatically. These records are securely stored and reviewed solely by authorized recruitment staff.
            </p>

            <p style="margin:0 0 6px;font-size:13.5px;font-weight:700;color:#0B1C3E;">Interview Rules</p>
            <table width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr><td style="padding:4px 0;font-size:13px;color:#64748B;line-height:1.6;">• Once started, the assessment cannot be paused or restarted.</td></tr>
                <tr><td style="padding:4px 0;font-size:13px;color:#64748B;line-height:1.6;">• Please remain in full-screen mode throughout the session.</td></tr>
                <tr><td style="padding:4px 0;font-size:13px;color:#64748B;line-height:1.6;">• Do not switch browser tabs, open other windows, or seek external assistance.</td></tr>
                <tr><td style="padding:4px 0;font-size:13px;color:#64748B;line-height:1.6;">• Stable internet and a functioning webcam/microphone are required.</td></tr>
            </table>
        </div>

        <!-- Integrity Notice -->
        <div style="background:#FEF2F2;border:1px solid #FEE2E2;border-radius:12px;padding:13px 16px;margin-bottom:24px;">
            <p style="margin:0;font-size:12.5px;line-height:1.6;color:#991B1B;">
                <strong style="color:#7F1D1D;">Integrity Notice:</strong> Impersonation, tab switching, or suspicious activity will be flagged and may result in disqualification.
            </p>
        </div>`;

    const html = renderEmailTemplate({
        eyebrow:  'Interview Invitation',
        title:    `Interview Invitation for ${jobTitle}`,
        intro:    `Hi ${candidateName || 'Candidate'}, you have been selected to proceed to the interview stage for the ${jobTitle} role.`,
        body,
        rows: [
            ['Position',        jobTitle],
            ['Assessment Type', hasVideoRound ? 'MCQ + AI Chat + Video' : 'MCQ + AI Chat'],
            ['Complete By',     deadlineStr],
            ['Attempt Policy',  'One attempt only — start when ready']
        ],
        ctaLabel: 'Start Interview',
        ctaUrl:   interviewUrl,
        ctaNote:  'Please start the interview only when you are ready with a stable internet connection.',
        note:     'One attempt only — once started, you cannot restart or retake unless the hiring team grants a fresh attempt.'
    });
    return sendEmail(candidateEmail, subject, html, `Start your interview for ${jobTitle}: ${interviewUrl}`);
};

const sendApplicationSubmittedEmail = async (candidateName, candidateEmail, jobTitle, applicationId) => {
    const dashboardUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/candidate/application/${applicationId}`;
    const subject = `We received your application for ${jobTitle}`;
    const html = renderEmailTemplate({
        eyebrow: 'Application Received',
        title:   'Application submitted successfully',
        intro:   `Hi ${candidateName || 'Candidate'}, thank you for applying for the ${jobTitle} role. We have received your application.`,
        body:    `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;">Our hiring team will carefully review your profile and resume. If your background matches the role requirements, you will be advanced to the next stage and notified by email.</p>`,
        rows: [
            ['Applied Position', jobTitle],
            ['Current Status',   'Under Review']
        ],
        ctaLabel: 'View Your Application',
        ctaUrl:   dashboardUrl,
        ctaNote:  'Track the latest status of your application anytime.',
        note:     'Keep your profile and resume updated so our hiring team always has your latest information.'
    });
    return sendEmail(candidateEmail, subject, html, `Your application for ${jobTitle} was received. View it: ${dashboardUrl}`);
};

const sendNewApplicationRecruiterEmail = async (recruiterName, recruiterEmail, candidateName, jobTitle, applicationId) => {
    const applicationUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/admin/candidate/${applicationId}`;
    const subject = `New application — ${candidateName || 'Candidate'} for ${jobTitle}`;
    const html = renderEmailTemplate({
        eyebrow: 'New Applicant',
        title:   'A new candidate has applied',
        intro:   `Hi ${recruiterName || 'Recruiter'}, a new application has been submitted for ${jobTitle} and is awaiting your review.`,
        body:    `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;">Review the applicant's ATS match score, resume, and questionnaire responses to determine the next step in your hiring pipeline.</p>`,
        rows: [
            ['Candidate',     candidateName || 'Candidate'],
            ['Applied Role',  jobTitle],
            ['Action Needed', 'Review ATS match score & applicant profile']
        ],
        ctaLabel: 'Review Applicant',
        ctaUrl:   applicationUrl,
        ctaNote:  'Open the applicant profile in your recruiter dashboard.',
        note:     'The candidate has already received an automatic application confirmation email.'
    });
    return sendEmail(recruiterEmail, subject, html, `New applicant for ${jobTitle}: ${candidateName || 'Candidate'}. Review: ${applicationUrl}`);
};

const sendStatusUpdateEmail = async (candidateName, candidateEmail, jobTitle, newStatusLabel, message) => {
    const subject = `Application update — ${jobTitle}`;
    const html = renderEmailTemplate({
        eyebrow: 'Status Update',
        title:   'Your application status has changed',
        intro:   `Hi ${candidateName || 'Candidate'}, there is a new update on your application for ${jobTitle}.`,
        body:    message ? `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;">${escapeHtml(message)}</p>` : '',
        rows: [
            ['Position',       jobTitle],
            ['Current Status', newStatusLabel]
        ],
        ctaLabel: 'Open Candidate Portal',
        ctaUrl:   `${CLIENT_URL}/candidate/dashboard`,
        note:     'Sign in to your candidate dashboard for full details and next steps.'
    });
    return sendEmail(candidateEmail, subject, html, `Application update for ${jobTitle}: ${newStatusLabel}`);
};

const sendInterviewCompletedCandidateEmail = async (candidateName, candidateEmail, jobTitle, applicationId) => {
    const dashboardUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/candidate/interview-invite/${applicationId}`;
    const subject = `AI interview submitted — ${jobTitle}`;
    const html = renderEmailTemplate({
        eyebrow: 'Interview Submitted',
        title:   'Your interview has been received',
        intro:   `Hi ${candidateName || 'Candidate'}, great work! Your interview for ${jobTitle} has been submitted successfully.`,
        body:    `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;">The recruitment team will now review your responses, proctoring data, and assessment report. You will be notified as soon as a decision is made.</p>`,
        rows: [
            ['Position',      jobTitle],
            ['Current Stage', 'Assessment Review'],
            ['Next Step',     'Await recruiter review']
        ],
        ctaLabel: 'View Application Status',
        ctaUrl:   dashboardUrl,
        ctaNote:  'Check your application status anytime.',
        note:     'No further action is required at this stage unless the hiring team reaches out.'
    });
    return sendEmail(candidateEmail, subject, html, `Your AI interview for ${jobTitle} was submitted. View status: ${dashboardUrl}`);
};

const sendInterviewCompletedRecruiterEmail = async (recruiterName, recruiterEmail, candidateName, jobTitle, applicationId) => {
    const applicationUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/admin/candidate/${applicationId}`;
    const subject = `AI interview complete — ${candidateName || 'Candidate'} · ${jobTitle}`;
    const html = renderEmailTemplate({
        eyebrow: 'Interview Complete',
        title:   'Candidate completed the interview',
        intro:   `Hi ${recruiterName || 'Recruiter'}, ${candidateName || 'the candidate'} has completed the interview for ${jobTitle}.`,
        body:    `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;">The full assessment report is now ready for review, including scored sections, candidate responses, and proctoring logs.</p>`,
        rows: [
            ['Candidate',     candidateName || 'Candidate'],
            ['Position',      jobTitle],
            ['Action Needed', 'Review assessment report & route candidate']
        ],
        ctaLabel: 'Open Assessment Review',
        ctaUrl:   applicationUrl,
        ctaNote:  'Open the full candidate report in the recruiter dashboard.',
        note:     'Only authorized recruiters and managers can access the detailed proctoring logs.'
    });
    return sendEmail(recruiterEmail, subject, html, `${candidateName || 'Candidate'} completed the AI interview for ${jobTitle}. Review: ${applicationUrl}`);
};

const sendInterviewSkippedCandidateEmail = async (candidateName, candidateEmail, jobTitle, applicationId, reason) => {
    const dashboardUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/candidate/interview-invite/${applicationId}`;
    const subject = `AI interview marked incomplete — ${jobTitle}`;
    const html = renderEmailTemplate({
        eyebrow: 'Interview Notice',
        title:   'Your interview was not completed',
        intro:   `Hi ${candidateName || 'Candidate'}, your interview session for ${jobTitle} was recorded as incomplete.`,
        body:    reason
            ? `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;"><strong>Reason recorded:</strong> ${escapeHtml(reason)}</p>`
            : '',
        rows: [
            ['Position',      jobTitle],
            ['Current Status', 'Interview Incomplete']
        ],
        ctaLabel: 'View Application',
        ctaUrl:   dashboardUrl,
        ctaNote:  'Check your application for further instructions.',
        note:     'If you experienced an unexpected technical issue, please contact our hiring team. A fresh attempt can be granted if verified.',
        tone:     'amber'
    });
    return sendEmail(candidateEmail, subject, html, `Your AI interview for ${jobTitle} was marked incomplete. Reason: ${reason || 'Not completed'}`);
};

const sendInterviewSkippedRecruiterEmail = async (recruiterName, recruiterEmail, candidateName, jobTitle, applicationId, reason) => {
    const applicationUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/admin/candidate/${applicationId}`;
    const subject = `AI interview incomplete — ${candidateName || 'Candidate'} · ${jobTitle}`;
    const html = renderEmailTemplate({
        eyebrow: 'Interview Incomplete',
        title:   'Candidate did not complete the interview',
        intro:   `Hi ${recruiterName || 'Recruiter'}, ${candidateName || 'the candidate'} did not finish the interview for ${jobTitle}.`,
        body:    reason
            ? `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;"><strong>Reason recorded:</strong> ${escapeHtml(reason)}</p>`
            : '',
        rows: [
            ['Candidate',     candidateName || 'Candidate'],
            ['Position',      jobTitle],
            ['Action Needed', 'Review incomplete attempt or grant retake']
        ],
        ctaLabel: 'Open Applicant Profile',
        ctaUrl:   applicationUrl,
        ctaNote:  'Open the applicant profile in your dashboard.',
        note:     'Use "Grant Second Chance" in the admin dashboard if the applicant had a valid reason.',
        tone:     'amber'
    });
    return sendEmail(recruiterEmail, subject, html, `${candidateName || 'Candidate'} did not complete the AI interview for ${jobTitle}. Review: ${applicationUrl}`);
};

const sendSelectionEmail = async (candidateName, candidateEmail, jobTitle, billRate, dateOfJoining) => {
    const subject = `Congratulations — You have been selected for ${jobTitle}`;
    const joiningDate = dateOfJoining
        ? new Date(dateOfJoining).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric' })
        : null;
    const html = renderEmailTemplate({
        eyebrow: 'Selection Confirmed',
        title:   `Congratulations, ${candidateName || 'Candidate'}!`,
        intro:   `We are thrilled to inform you that you have been selected for the ${jobTitle} role.`,
        body:    `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;">This is a formal confirmation of your selection. Our onboarding team will be in touch shortly with next steps, including document verification and joining formalities. Please keep all required credentials ready.</p>`,
        rows: [
            ['Position',               jobTitle],
            billRate    ? ['Agreed Bill Rate',         billRate]    : null,
            joiningDate ? ['Expected Date of Joining', joiningDate] : null
        ].filter(Boolean),
        ctaLabel: 'Open Candidate Portal',
        ctaUrl:   `${CLIENT_URL}/candidate/dashboard`,
        note:     'Please keep your identity, education, and previous employment documents ready for verification.',
        tone:     'success'
    });
    return sendEmail(candidateEmail, subject, html, `Congratulations! You have been selected for ${jobTitle}.`);
};

const sendJobCreatedSpocEmail = async ({ spocName, spocEmail, jobTitle, companyName, department, location, jobType, numberOfOpenings, createdByName }) => {
    const subject = `New Job Opening: ${jobTitle} — Action Required`;
    const html = renderEmailTemplate({
        eyebrow: 'New Job Assigned',
        title:   `New position opened for ${companyName}`,
        intro:   `Hi ${spocName}, a new job opening has been created for ${companyName} and you are assigned as the point of contact.`,
        rows: [
            ['Position',       jobTitle],
            ['Company',        companyName],
            department        ? ['Department',   department]        : null,
            location          ? ['Location',     location]          : null,
            jobType           ? ['Job Type',     jobType.replace(/_/g, ' ')]    : null,
            numberOfOpenings  ? ['Openings',     String(numberOfOpenings)]      : null,
            createdByName     ? ['Created By',   createdByName]                 : null,
        ].filter(Boolean),
        ctaLabel: 'Open Job in Portal',
        ctaUrl:   `${CLIENT_URL}/login`,
        note:     'Please coordinate with the recruitment team for candidate pipelines and next steps.',
        tone:     'indigo'
    });
    return sendEmail(spocEmail, subject, html, `A new job "${jobTitle}" has been created for ${companyName}. You are assigned as the SPOC.`);
};

const sendWelcomeStaffEmail = async ({ name, email, role, temporaryPassword, loginUrl, portalAccessCode, companyName }) => {
    const subject = `Your ${BRAND.name} account is ready — action required`;

    const rows = [];
    if (companyName) {
        rows.push(['Company', companyName]);
    }
    rows.push(['Login Email', email]);
    rows.push(['Temporary Password', temporaryPassword]);
    rows.push(['Assigned Role', role ? role.replace(/_/g, ' ').toUpperCase() : 'SPOC']);
    if (portalAccessCode) {
        rows.push(['Portal Access Code', portalAccessCode]);
    }

    const html = renderEmailTemplate({
        eyebrow: 'Account Created',
        title:   `Welcome to ${BRAND.name}, ${name || 'Team Member'}!`,
        intro:   `An account has been created for you on ${BRAND.name}. Use the temporary credentials below to log in for the first time.`,
        body:    `<p style="margin:0 0 12px;font-size:14px;line-height:1.7;color:#475569;">You will be prompted to set a new, secure password immediately after your first login. Your temporary password will expire once updated.</p>`,
        rows,
        ctaLabel: 'Log In Now',
        ctaUrl:   loginUrl || `${CLIENT_URL}/login`,
        note:     'If you did not expect this email or believe it was sent in error, please contact your administrator.',
        tone:     'indigo'
    });
    return sendEmail(email, subject, html,
        `Your ${BRAND.name} account has been created.\nEmail: ${email}\nTemporary password: ${temporaryPassword}${portalAccessCode ? `\nCompany Portal Access Code: ${portalAccessCode}` : ''}\nLogin URL: ${loginUrl || CLIENT_URL + '/login'}\nYou will be asked to set a new password on first login.`
    );
};

const formatEmailDateTime = (val) => {
    if (!val) return 'TBD';
    if (typeof val === 'object') {
        return formatInterviewScheduleDisplay(val);
    }
    try {
        const d = new Date(val);
        if (isNaN(d.getTime())) return String(val);
        return d.toLocaleString('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        });
    } catch {
        return String(val);
    }
};

const sendCompanyRoundScheduledEmail = async ({
    candidateName,
    candidateEmail,
    jobTitle,
    companyName,
    roundName,
    roundType,
    schedulingMethod,
    scheduledAt,
    scheduledEndTime,
    interviewDate,
    interviewStartTime,
    interviewEndTime,
    meetingLink,
    location,
    proposedSlots,
    notes,
    adminCc
}) => {
    const subject = `Interview Schedule Update: ${roundName} for ${jobTitle}`;
    const rows = [
        ['Job Position',    jobTitle],
        ['Interview Round', roundName],
        ['Round Type',      roundType || 'General']
    ];

    if (notes) {
        rows.push(['Instructions', notes]);
    }

    const scheduleDisplay = formatInterviewScheduleDisplay({
        interviewDate,
        interviewStartTime,
        interviewEndTime,
        scheduledAt: typeof scheduledAt === 'string' ? scheduledAt : scheduledAt?.scheduledAt,
        scheduledEndTime: typeof scheduledEndTime === 'string' ? scheduledEndTime : scheduledAt?.scheduledEndTime
    });

    const icsStart = typeof scheduledAt === 'string' ? scheduledAt : scheduledAt?.scheduledAt;
    const icsEnd = typeof scheduledEndTime === 'string' ? scheduledEndTime : scheduledAt?.scheduledEndTime;
    const icsDuration = (interviewStartTime && interviewEndTime)
        ? calculateDurationMinutes(interviewStartTime, interviewEndTime)
        : (icsStart && icsEnd)
        ? Math.max(15, Math.round((new Date(icsEnd).getTime() - new Date(icsStart).getTime()) / 60000))
        : 60;

    let bodyMsg = '';
    let icalEvent = null;
    let attachments = [];

    if (schedulingMethod === 'face_to_face' || schedulingMethod === 'fixed_date') {
        rows.push(['Interview Mode', 'Face to Face (In-Person Interview)']);
        rows.push(['Date & Time', scheduleDisplay]);
        if (location) {
            rows.push(['Office Address', location]);
        }
        bodyMsg = `<p style="margin:0 0 12px;font-size:14px;color:#475569;">Your in-person interview for <strong>${escapeHtml(roundName)}</strong> has been scheduled. Please visit the specified location on the scheduled date and time.</p>`;

        if (icsStart) {
            const icsContent = generateICS({
                summary: `In-Person Interview: ${roundName} - ${jobTitle}`,
                description: `Interview Round: ${roundName}\nPosition: ${jobTitle}\nMode: Face to Face (In-Person)\nSchedule: ${scheduleDisplay}${location ? `\nLocation: ${location}` : ''}${notes ? `\nNotes: ${notes}` : ''}`,
                location: location || 'Office Location',
                start: icsStart,
                end: icsEnd,
                durationMinutes: icsDuration
            });

            if (icsContent) {
                icalEvent = {
                    filename: 'interview-invite.ics',
                    method: 'REQUEST',
                    content: icsContent
                };
                attachments = [
                    {
                        filename: 'interview-invite.ics',
                        content: icsContent,
                        contentType: 'text/calendar; method=REQUEST; charset=UTF-8'
                    }
                ];
            }
        }
    } else if (schedulingMethod === 'direct') {
        rows.push(['Interview Mode', 'Online Video Meeting']);
        rows.push(['Date & Time', scheduleDisplay]);
        if (meetingLink) {
            rows.push(['Meeting Link', `<a href="${escapeHtml(meetingLink)}" target="_blank" style="color:#16734D;font-weight:700;text-decoration:underline;">${escapeHtml(meetingLink)}</a>`]);
        }
        bodyMsg = `<p style="margin:0 0 12px;font-size:14px;color:#475569;">Your online video interview for <strong>${escapeHtml(roundName)}</strong> has been scheduled. Please check your calendar invite and test your connection prior to the session.</p>`;

        if (icsStart) {
            const icsContent = generateICS({
                summary: `Interview: ${roundName} - ${jobTitle}`,
                description: `Interview Round: ${roundName}\nPosition: ${jobTitle}\nSchedule: ${scheduleDisplay}${meetingLink ? `\nMeeting Link: ${meetingLink}` : ''}${notes ? `\nNotes: ${notes}` : ''}`,
                location: meetingLink || 'Online Interview',
                start: icsStart,
                end: icsEnd,
                durationMinutes: icsDuration
            });

            if (icsContent) {
                icalEvent = {
                    filename: 'interview-invite.ics',
                    method: 'REQUEST',
                    content: icsContent
                };
                attachments = [
                    {
                        filename: 'interview-invite.ics',
                        content: icsContent,
                        contentType: 'text/calendar; method=REQUEST; charset=UTF-8'
                    }
                ];
            }
        }
    } else if (schedulingMethod === 'candidate_availability') {
        bodyMsg = `<p style="margin:0 0 12px;font-size:14px;color:#475569;">You have a request for your interview availability for <strong>${escapeHtml(roundName)}</strong>. Please log into your candidate portal to select your preferred date & time within the next 7 days.</p>`;
    } else if (schedulingMethod === 'proposed_slots') {
        if (proposedSlots && proposedSlots.length) {
            const formattedSlotsHtml = `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:6px;">` +
                proposedSlots.map((s, idx) => `
                    <tr>
                        <td style="padding:5px 0;">
                            <div style="background:#F0FDF4;border:1px solid #DCFCE7;border-radius:10px;padding:9px 14px;font-size:13px;color:#0C5136;font-weight:600;">
                                <span style="display:inline-block;padding:2px 8px;border-radius:6px;background:#DCFCE7;color:#166534;font-size:11px;font-weight:700;margin-right:8px;text-transform:uppercase;">Slot ${idx + 1}</span>
                                ${escapeHtml(formatInterviewScheduleDisplay(s))}
                            </div>
                        </td>
                    </tr>
                `).join('') +
                `</table>`;
            rows.push(['Proposed Slots', formattedSlotsHtml]);
        }
        bodyMsg = `<p style="margin:0 0 12px;font-size:14px;color:#475569;">Time slots have been proposed for <strong>${escapeHtml(roundName)}</strong>. Please log into your candidate portal to select your preferred slot from the options below.</p>`;
    }

    const html = renderEmailTemplate({
        eyebrow: 'Interview Schedule',
        title:   `Interview Invite: ${roundName}`,
        intro:   `Hello ${candidateName || 'Candidate'},`,
        body:    bodyMsg,
        rows,
        ctaLabel: 'Open Candidate Portal',
        ctaUrl:   `${CLIENT_URL}/candidate/dashboard`,
        tone:    'indigo'
    });

    return sendEmail(candidateEmail, subject, html, null, adminCc, { icalEvent, attachments });
};

const sendCandidateRoundResponseEmail = async ({
    candidateName,
    candidateEmail,
    jobTitle,
    companyName,
    roundName,
    selectedDate,
    selectedSlot,
    companySpocEmail,
    notes,
    adminCc
}) => {
    const subject = `Candidate Availability Response: ${candidateName} for ${roundName}`;
    const scheduleDisplay = formatInterviewScheduleDisplay(selectedSlot || selectedDate);
    const rows = [
        ['Candidate',       candidateName],
        ['Position',        jobTitle],
        ['Interview Round', roundName],
        ['Selected Slot',   scheduleDisplay]
    ];

    if (notes) {
        rows.push(['Notes / Instructions', notes]);
    }

    let icalEvent = null;
    let attachments = [];

    const icsStart = (selectedSlot && selectedSlot.startIso) || (typeof selectedDate === 'string' ? selectedDate : selectedDate?.scheduledAt);
    const icsEnd = (selectedSlot && selectedSlot.endIso) || (typeof selectedDate === 'object' ? selectedDate?.scheduledEndTime : null);
    const icsDuration = (selectedSlot && selectedSlot.startTime && selectedSlot.endTime)
        ? calculateDurationMinutes(selectedSlot.startTime, selectedSlot.endTime)
        : 60;

    if (icsStart) {
        const icsContent = generateICS({
            summary: `Interview: ${roundName} - ${jobTitle} (${candidateName})`,
            description: `Candidate: ${candidateName}\nPosition: ${jobTitle}\nRound: ${roundName}\nSchedule: ${scheduleDisplay}${notes ? `\nNotes: ${notes}` : ''}`,
            location: 'Online Interview',
            start: icsStart,
            end: icsEnd,
            durationMinutes: icsDuration
        });

        if (icsContent) {
            icalEvent = {
                filename: 'interview-invite.ics',
                method: 'REQUEST',
                content: icsContent
            };
            attachments = [
                {
                    filename: 'interview-invite.ics',
                    content: icsContent,
                    contentType: 'text/calendar; method=REQUEST; charset=UTF-8'
                }
            ];
        }
    }

    const html = renderEmailTemplate({
        eyebrow: 'Availability Confirmed',
        title:   `Candidate Selected Interview Time`,
        intro:   `Hello Hiring Team,`,
        body:    `<p style="margin:0 0 12px;font-size:14px;line-height:1.7;color:#475569;">Candidate <strong>${escapeHtml(candidateName)}</strong> has selected their preferred interview time slot for <strong>${escapeHtml(roundName)}</strong> (${escapeHtml(jobTitle)}).</p>`,
        rows,
        ctaLabel: 'View Candidate in Portal',
        ctaUrl:   `${CLIENT_URL}/login`,
        tone:    'indigo'
    });

    const recipients = [companySpocEmail].filter(Boolean);
    return sendEmail(recipients.join(', ') || candidateEmail, subject, html, null, adminCc, { icalEvent, attachments });
};

const sendCompanySelectionNotificationEmail = async ({
    candidateName, candidateEmail, jobTitle, companyName, adminCc
}) => {
    const subject = `Candidate Selected by Company: ${candidateName} for ${jobTitle} (${companyName})`;
    const rows = [
        ['Candidate', candidateName],
        ['Company',   companyName],
        ['Position',  jobTitle],
        ['Status',    'Selected by Company']
    ];

    const html = renderEmailTemplate({
        eyebrow: 'Candidate Selection',
        title:   `Candidate Selected by ${companyName}`,
        intro:   `${companyName} has completed all interview rounds and selected ${candidateName} for the ${jobTitle} role. Action required to issue official selection notification.`,
        rows,
        ctaLabel: 'Confirm Candidate Selection',
        ctaUrl:   `${CLIENT_URL}/admin/applicants`,
        tone:    'emerald'
    });

    return sendEmail(adminCc || candidateEmail, subject, html, null, adminCc);
};

const sendPasswordResetEmail = async (candidateName, candidateEmail, resetUrl) => {
    const subject = `Reset Your Password - ${BRAND.name}`;
    const rows = [
        ['Account Email', candidateEmail],
        ['Link Validity', '1 Hour']
    ];

    const html = renderEmailTemplate({
        eyebrow:    'Security Alert',
        title:      'Reset Your Password',
        intro:      `Hello ${candidateName || 'Candidate'}, we received a request to reset your password for your ${BRAND.name} account. Click the button below to choose a new password.`,
        rows,
        ctaLabel:   'Reset Password',
        ctaUrl:     resetUrl,
        ctaNote:    'For your security, this reset link expires in 1 hour.',
        showRawUrl: false,
        note:       'If you did not request a password reset, you can safely ignore this email. Your current password remains active.',
        tone:       'indigo'
    });

    return sendEmail(candidateEmail, subject, html);
};

const sendProfileUpdatedEmail = async (candidateName, newEmail) => {
    const subject = 'Your Profile Details Have Been Updated';
    const html = renderEmailTemplate({
        eyebrow: 'Profile Updated',
        title:   'Your account details have been updated',
        intro:   `Hi ${candidateName || 'User'}, your profile email address has been successfully updated in ${BRAND.name}.`,
        body:    `<p style="margin:0;font-size:14px;line-height:1.75;color:#475569;">All active job applications, ATS records, and interview schedules associated with your account are now linked to <strong>${escapeHtml(newEmail)}</strong>.</p>`,
        rows: [
            ['Updated Email', newEmail],
            ['Status',        'Active & Verified']
        ],
        ctaLabel: 'Open Candidate Portal',
        ctaUrl:   `${CLIENT_URL}/candidate/dashboard`,
        note:     'If you did not make this change, please contact our support or recruitment team immediately.'
    });
    return sendEmail(newEmail, subject, html, `Your profile email has been updated to ${newEmail}.`);
};

const sendJobOpportunityInvitationEmail = async ({
    candidateName,
    candidateEmail,
    jobTitle,
    companyName,
    jobLink,
    jobDetails = {},
    customSubject,
    adminCc
}) => {
    const atCompany = companyName ? ` at ${companyName}` : '';
    const subject = customSubject || `We found a job opportunity for you: ${jobTitle}${atCompany}`;
    const rows = [
        ['Position', jobTitle],
        companyName ? ['Company / Client', companyName] : null,
        jobDetails.location ? ['Location', jobDetails.location] : null,
        jobDetails.workMode ? ['Work Mode', jobDetails.workMode] : null,
        jobDetails.experience ? ['Experience Required', jobDetails.experience] : null,
        ['Next Step', 'Visit portal & submit application']
    ].filter(Boolean);

    const bodyHtml = `
        <p style="margin:0 0 14px;font-size:14px;line-height:1.75;color:#475569;">
            We reviewed your profile and technical experience and found an exciting role that matches your skills for the <strong>${escapeHtml(jobTitle)}</strong> position${escapeHtml(atCompany)}.
        </p>
        <p style="margin:0 0 14px;font-size:14px;line-height:1.75;color:#475569;">
            We would love to invite you to consider this opportunity. To review the full job description, register your profile, and apply directly, click the button below:
        </p>
    `;

    const html = renderEmailTemplate({
        eyebrow: 'Job Opportunity',
        title:   `Opportunity Found: ${jobTitle}`,
        intro:   `Hi ${candidateName || 'Candidate'}, we came across your profile and found a position matching your background${atCompany}.`,
        body:    bodyHtml,
        rows,
        ctaLabel: 'View Job & Apply',
        ctaUrl:   jobLink,
        ctaNote:  'Register a candidate profile to apply and track your interview rounds.',
        note:     'If you do not have an account yet, you can create a free candidate profile to track your application.',
        tone:     'indigo'
    });

    const fallbackText = `Hi ${candidateName || 'Candidate'},\n\nWe found a job opportunity for you: ${jobTitle}${atCompany}.\n\nTo view the job description, register on our site, and apply, please visit:\n${jobLink}\n\nBest regards,\n${BRAND.name} Team`;
    return sendEmail(candidateEmail, subject, html, fallbackText, adminCc);
};

module.exports = {
    sendEmail,
    sendApplicationSubmittedEmail,
    sendNewApplicationRecruiterEmail,
    sendInterviewAssignmentEmail,
    sendStatusUpdateEmail,
    sendInterviewCompletedCandidateEmail,
    sendInterviewCompletedRecruiterEmail,
    sendInterviewSkippedCandidateEmail,
    sendInterviewSkippedRecruiterEmail,
    sendSelectionEmail,
    sendJobCreatedSpocEmail,
    sendWelcomeStaffEmail,
    sendCompanyRoundScheduledEmail,
    sendCandidateRoundResponseEmail,
    sendCompanySelectionNotificationEmail,
    sendPasswordResetEmail,
    sendProfileUpdatedEmail,
    sendJobOpportunityInvitationEmail,
    isEmailTestingMode,
    renderEmailTemplate
};
