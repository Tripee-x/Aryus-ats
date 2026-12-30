const prisma = require('../utils/prismaClient');
const { encrypt, decrypt } = require('../utils/encryption');
const { validateApiKey, checkKeyHealth, QUOTA_LIMIT_MESSAGE, INVALID_KEY_MESSAGE } = require('../services/multiAiProviderService');

const CURRENT_TERMS_VERSION = 'v1.0';
const CURRENT_PRIVACY_VERSION = 'v1.0';

const SUPPORTED_PROVIDERS = [
    {
        id: 'GOOGLE_GEMINI',
        name: 'Google Gemini',
        tagline: 'Fast, high-quality reasoning with generous free tier',
        models: ['gemini-2.5-flash', 'gemini-3.6-flash'],
        badge: 'Recommended',
        keyFormatHelp: 'Starts with "AIzaSy..."',
        steps: [
            'Go to Google AI Studio at https://aistudio.google.com/',
            'Sign in with your Google account',
            'Click on "Get API key" from the left navigation or top right',
            'Click "Create API key in new project" or select an existing project',
            'Copy your generated API key and paste it here.',
        ],
        docsUrl: 'https://aistudio.google.com/app/apikey',
    },
    {
        id: 'OPENAI',
        name: 'OpenAI',
        tagline: 'GPT-4o Mini / GPT-4o models for enterprise evaluation',
        models: ['gpt-4o-mini', 'gpt-4o'],
        badge: 'Popular',
        keyFormatHelp: 'Starts with "sk-..." or "sk-proj-..."',
        steps: [
            'Visit OpenAI Platform at https://platform.openai.com/',
            'Log in and navigate to Dashboard -> API Keys',
            'Click "Create new secret key", name it, and copy the key',
            'Ensure your OpenAI account has active billing credits or free trial quota',
            'Paste your secret key here.',
        ],
        docsUrl: 'https://platform.openai.com/api-keys',
    },
    {
        id: 'GROQ',
        name: 'Groq Cloud',
        tagline: 'Ultra-fast LPU inference (Llama 3.3 70B & Mixtral)',
        models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
        badge: 'Fastest',
        keyFormatHelp: 'Starts with "gsk_..."',
        steps: [
            'Visit Groq Console at https://console.groq.com/',
            'Sign in and navigate to API Keys section',
            'Click "Create API Key" and copy the token',
            'Paste your Groq API key here.',
        ],
        docsUrl: 'https://console.groq.com/keys',
    },
    {
        id: 'ANTHROPIC',
        name: 'Anthropic Claude',
        tagline: 'Claude 3.5 Haiku & Sonnet with state-of-the-art interview intelligence',
        models: ['claude-3-5-haiku-20241022', 'claude-3-5-sonnet-20241022'],
        badge: 'Advanced',
        keyFormatHelp: 'Starts with "sk-ant-..."',
        steps: [
            'Visit Anthropic Console at https://console.anthropic.com/',
            'Sign in and navigate to API Keys in account settings',
            'Click "Create Key" and copy the secret key',
            'Ensure you have credit balance in your Anthropic account',
            'Paste your Anthropic key here.',
        ],
        docsUrl: 'https://console.anthropic.com/settings/keys',
    },
];

function maskApiKey(key) {
    if (!key || typeof key !== 'string') return '';
    if (key.length <= 8) return '****';
    return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

/**
 * Get candidate's AI status, free trial eligibility, active credential & historical consent log.
 */
const getStatus = async (req, res) => {
    try {
        const candidateId = req.user.userId;

        // Fetch candidate details
        const candidate = await prisma.candidate.findUnique({
            where: { id: candidateId },
            select: { id: true, name: true, email: true },
        });

        if (!candidate) return res.status(404).json({ error: 'Candidate not found' });

        // Count mock interviews created by candidate
        const mockInterviews = await prisma.mockInterview.findMany({
            where: { candidateId },
            select: { id: true, status: true, paymentStatus: true, isFreeTrial: true, createdAt: true },
        });

        const totalMocks = mockInterviews.length;
        const completedMocks = mockInterviews.filter(m => m.status === 'completed').length;
        const freeTrialUsed = totalMocks > 0;
        const freeTrialAvailable = totalMocks === 0;

        // Fetch active credential
        const activeCred = await prisma.candidateAICredential.findFirst({
            where: { candidateId, isActive: true },
            orderBy: { createdAt: 'desc' },
        });

        // Fetch all historical credentials (consent log)
        const history = await prisma.candidateAICredential.findMany({
            where: { candidateId },
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                provider: true,
                consent: true,
                consentTime: true,
                termsVersion: true,
                privacyVersion: true,
                isActive: true,
                ipAddress: true,
                lastValidatedAt: true,
                createdAt: true,
            },
        });

        let activeDetails = null;
        let isUnlocked = false;

        if (activeCred) {
            let decryptedKey = '';
            try {
                decryptedKey = decrypt(activeCred.encryptedApiKey);
            } catch {
                decryptedKey = '';
            }

            // Instant format check for status endpoint (live network probe runs on save/interview)
            const isValidFormat = Boolean(decryptedKey && decryptedKey.length >= 8);
            const validation = { valid: isValidFormat };

            activeDetails = {
                id: activeCred.id,
                candidateId: candidate.id,
                candidateName: candidate.name,
                candidateEmail: candidate.email,
                provider: activeCred.provider,
                maskedKey: maskApiKey(decryptedKey),
                consent: activeCred.consent,
                consentTime: activeCred.consentTime,
                termsVersion: activeCred.termsVersion,
                privacyVersion: activeCred.privacyVersion,
                isActive: activeCred.isActive,
                lastValidatedAt: activeCred.lastValidatedAt,
                isValid: validation.valid,
                isKeyInvalid: !validation.valid,
                isQuotaLimit: false,
                hasCreditIssue: false,
                warningMessage: null,
                keyErrorMessage: null,
            };

            // Allow all authenticated accounts with valid key to access interviews
            isUnlocked = Boolean(validation.valid);
        }

        let currentTermsVersion = CURRENT_TERMS_VERSION;
        let currentPrivacyVersion = CURRENT_PRIVACY_VERSION;
        let termsContent = DEFAULT_TERMS_CONTENT;
        let privacyContent = DEFAULT_PRIVACY_CONTENT;

        try {
            const legal = await prisma.legalSetting.findUnique({ where: { key: 'LEGAL_VERSIONS' } });
            if (legal) {
                currentTermsVersion = legal.termsVersion || CURRENT_TERMS_VERSION;
                currentPrivacyVersion = legal.privacyVersion || CURRENT_PRIVACY_VERSION;
                termsContent = legal.termsContent || DEFAULT_TERMS_CONTENT;
                privacyContent = legal.privacyContent || DEFAULT_PRIVACY_CONTENT;
            }
        } catch {
            // fallback to defaults
        }

        res.json({
            candidate: {
                id: candidate.id,
                name: candidate.name,
                email: candidate.email,
            },
            freeTrialAvailable,
            freeTrialUsed,
            totalMocks,
            completedMocks,
            isUnlocked,
            activeCredential: activeDetails,
            supportedProviders: SUPPORTED_PROVIDERS,
            currentVersions: {
                termsVersion: currentTermsVersion,
                privacyVersion: currentPrivacyVersion,
                termsContent,
                privacyContent,
            },
            consentHistory: history,
        });
    } catch (err) {
        console.error('[CandidateAI getStatus] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

/**
 * Validate a candidate token without saving.
 */
const validateTokenOnly = async (req, res) => {
    try {
        const { provider, apiKey } = req.body;
        if (!provider || !apiKey) {
            return res.status(400).json({ error: 'Provider and API Key are required' });
        }

        const result = await validateApiKey(provider, apiKey);
        if (!result.valid) {
            return res.status(400).json({
                valid: false,
                isQuotaLimit: result.isQuotaLimit || false,
                error: result.error || 'Token validation failed',
            });
        }

        res.json({ valid: true, provider, message: 'API token is valid and active.' });
    } catch (err) {
        console.error('[CandidateAI validateTokenOnly] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

/**
 * Save candidate API key & consent.
 * 1. Validates key live.
 * 2. Sets previous records to isActive = false (preserves historical consent).
 * 3. Encrypts token with AES-256-GCM.
 * 4. Inserts new active record with audit info.
 */
const saveCredential = async (req, res) => {
    try {
        const candidateId = req.user.userId;
        const { provider, apiKey, consent, termsVersion, privacyVersion } = req.body;

        if (!provider || !apiKey) {
            return res.status(400).json({ error: 'Provider and API Key are required' });
        }
        if (!consent) {
            return res.status(400).json({ error: 'You must provide consent and accept the terms to unlock mock interviews.' });
        }

        const validProv = SUPPORTED_PROVIDERS.find(p => p.id === provider.toUpperCase());
        if (!validProv) {
            return res.status(400).json({ error: `Unsupported AI provider: ${provider}` });
        }

        // Live validation against provider API
        const validation = await validateApiKey(validProv.id, apiKey.trim());
        if (!validation.valid && validation.isKeyInvalid) {
            return res.status(400).json({
                valid: false,
                isKeyInvalid: true,
                isQuotaLimit: validation.isQuotaLimit || false,
                error: validation.error || 'The provided API key could not be verified with the provider.',
            });
        }

        const ipAddress = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || req.ip || null;
        const userAgent = req.headers['user-agent'] || null;

        const encryptedApiKey = encrypt(apiKey.trim());

        // Resolve current active legal versions
        let activeTerms = termsVersion || CURRENT_TERMS_VERSION;
        let activePrivacy = privacyVersion || CURRENT_PRIVACY_VERSION;
        try {
            const legal = await prisma.legalSetting.findUnique({ where: { key: 'LEGAL_VERSIONS' } });
            if (legal) {
                activeTerms = termsVersion || legal.termsVersion || CURRENT_TERMS_VERSION;
                activePrivacy = privacyVersion || legal.privacyVersion || CURRENT_PRIVACY_VERSION;
            }
        } catch {}

        // Deactivate all previous active credentials for this candidate
        await prisma.candidateAICredential.updateMany({
            where: { candidateId, isActive: true },
            data: { isActive: false },
        });

        // Insert new active credential
        const credential = await prisma.candidateAICredential.create({
            data: {
                candidateId,
                provider: validProv.id,
                encryptedApiKey,
                consent: true,
                consentTime: new Date(),
                termsVersion: activeTerms,
                privacyVersion: activePrivacy,
                isActive: true,
                ipAddress,
                userAgent,
                lastValidatedAt: new Date(),
            },
        });

        res.status(201).json({
            message: `API token for ${validProv.name} encrypted and saved successfully. Mock interviews unlocked!`,
            credential: {
                id: credential.id,
                provider: credential.provider,
                maskedKey: maskApiKey(apiKey.trim()),
                consent: credential.consent,
                consentTime: credential.consentTime,
                termsVersion: credential.termsVersion,
                privacyVersion: credential.privacyVersion,
                isActive: credential.isActive,
            },
        });
    } catch (err) {
        console.error('[CandidateAI saveCredential] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

/**
 * Remove/Deactivate active credential if candidate chooses to remove key.
 */
const removeActiveCredential = async (req, res) => {
    try {
        const candidateId = req.user.userId;
        await prisma.candidateAICredential.updateMany({
            where: { candidateId, isActive: true },
            data: { isActive: false },
        });
        res.json({ message: 'Active AI credentials deactivated successfully.' });
    } catch (err) {
        console.error('[CandidateAI removeActiveCredential] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

const DEFAULT_TERMS_CONTENT = `• AES-256-GCM Private Key Encryption: Your API credentials are cryptographically encrypted using AES-256-GCM before being stored in the database vault.
• Account-Exclusive Practice Execution: Your API token is used solely to generate AI interviewer prompts, questions, and performance evaluations for your own practice sessions.
• Strict Data Privacy & Non-Sharing: Your API credentials will never be shared with recruiters, hiring managers, other candidates, or used for third-party batch operations.
• Full Candidate Control & Revocation: You retain full ownership of your credentials and can update, change provider, or revoke/deactivate your key at any time.
• Direct Provider Billing: API token usage is consumed directly under your provider account (Google Gemini, OpenAI, Groq, Anthropic) according to their respective pricing tiers.`;

const DEFAULT_PRIVACY_CONTENT = `• Purpose of Processing: Technical interview questions and evaluation rubrics are generated strictly using role requirements and your submitted mock interview context.
• Zero Plaintext Token Storage: Decryption occurs ephemerally in-memory only during active interview generation and is never logged in plaintext.
• Immutable Consent Audit Trail: Consent timestamps, legal version numbers, IP address, and provider choices are preserved in audit records for compliance verification.
• Right to Erasure & Deactivation: Candidates can deactivate their stored credentials at any time, immediately neutralizing them from any future execution.
• Candidate Access & Transparency: You have complete visibility into which AI provider and token is active on your practice profile.`;

/**
 * [Admin / Staff] Get current legal versions and texts.
 */
const getLegalSettings = async (req, res) => {
    try {
        let legal = await prisma.legalSetting.findUnique({ where: { key: 'LEGAL_VERSIONS' } });
        if (!legal) {
            legal = await prisma.legalSetting.upsert({
                where: { key: 'LEGAL_VERSIONS' },
                create: {
                    key: 'LEGAL_VERSIONS',
                    termsVersion: CURRENT_TERMS_VERSION,
                    privacyVersion: CURRENT_PRIVACY_VERSION,
                    termsContent: DEFAULT_TERMS_CONTENT,
                    privacyContent: DEFAULT_PRIVACY_CONTENT,
                    updatedByEmail: 'system',
                },
                update: {},
            });
        }
        res.json(legal);
    } catch (err) {
        console.error('[Admin getLegalSettings] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

/**
 * [Admin / Staff] Update legal versions and texts.
 */
const updateLegalSettings = async (req, res) => {
    try {
        const { termsVersion, privacyVersion, termsContent, privacyContent } = req.body;
        const staffEmail = req.user?.email || 'admin';

        const updated = await prisma.legalSetting.upsert({
            where: { key: 'LEGAL_VERSIONS' },
            create: {
                key: 'LEGAL_VERSIONS',
                termsVersion: termsVersion?.trim() || CURRENT_TERMS_VERSION,
                privacyVersion: privacyVersion?.trim() || CURRENT_PRIVACY_VERSION,
                termsContent: termsContent || null,
                privacyContent: privacyContent || null,
                updatedByEmail: staffEmail,
            },
            update: {
                termsVersion: termsVersion?.trim() || undefined,
                privacyVersion: privacyVersion?.trim() || undefined,
                termsContent: termsContent !== undefined ? termsContent : undefined,
                privacyContent: privacyContent !== undefined ? privacyContent : undefined,
                updatedByEmail: staffEmail,
            },
        });

        res.json({
            message: 'Terms & Conditions and Privacy Policy versions updated successfully!',
            settings: updated,
        });
    } catch (err) {
        console.error('[Admin updateLegalSettings] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

module.exports = {
    CURRENT_TERMS_VERSION,
    CURRENT_PRIVACY_VERSION,
    SUPPORTED_PROVIDERS,
    getStatus,
    validateTokenOnly,
    saveCredential,
    removeActiveCredential,
    getLegalSettings,
    updateLegalSettings,
};
