const twilio = require('twilio');
const { WebSocketServer, WebSocket } = require('ws');
const prisma = require('../utils/prismaClient');
const { evaluateAnswer, processScreening } = require('./voiceScreeningAIService');
const { assertExternalAllowed, isDemoMode } = require('./demo/config');

const TERMINAL_STATUSES = new Set(['DECLINED', 'NOT_AVAILABLE', 'COMPLETED', 'NO_ANSWER', 'BUSY', 'FAILED', 'CANCELED']);
const ACTIVE_STATUSES = new Set(['APPROVED', 'QUEUED', 'INITIATED', 'RINGING', 'IN_PROGRESS']);

const safeArray = (value) => {
    if (Array.isArray(value)) return value;
    try {
        const parsed = JSON.parse(value || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const requiredEnv = (name) => {
    const value = String(process.env[name] || '').trim();
    if (!value) throw new Error(`${name} is not configured`);
    return value;
};

const getPublicBaseUrl = () => requiredEnv('PUBLIC_BASE_URL').replace(/\/+$/, '');

const getTwilioClient = () => twilio(
    requiredEnv('TWILIO_ACCOUNT_SID'),
    requiredEnv('TWILIO_AUTH_TOKEN')
);

const normalizePhoneForTwilio = (value) => {
    let phone = String(value || '').trim().replace(/[\s().-]/g, '');
    if (phone.startsWith('00')) phone = `+${phone.slice(2)}`;
    if (/^0\d{10}$/.test(phone)) phone = `+91${phone.slice(1)}`;
    if (/^\d{10}$/.test(phone)) phone = `+91${phone}`;
    if (/^91\d{10}$/.test(phone)) phone = `+${phone}`;
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
        throw new Error('Candidate phone must be a valid E.164 number, for example +919876543210');
    }
    return phone;
};

const createOutboundCall = async (session) => {
    // The one place a call is placed; the demo never dials a number a visitor typed.
    assertExternalAllowed();
    const baseUrl = getPublicBaseUrl();
    const call = await getTwilioClient().calls.create({
        to: session.phone,
        from: requiredEnv('TWILIO_PHONE_NUMBER'),
        url: `${baseUrl}/api/voice-screenings/twiml/${session.id}`,
        method: 'POST',
        statusCallback: `${baseUrl}/api/voice-screenings/status/${session.id}`,
        statusCallbackMethod: 'POST',
        statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
        machineDetection: 'Enable',
        timeout: Number(process.env.TWILIO_CALL_TIMEOUT_SECONDS || 30)
    });

    return prisma.voiceScreeningSession.update({
        where: { id: session.id },
        data: { twilioCallSid: call.sid, status: 'QUEUED', failureReason: null }
    });
};

const buildScreeningTwiML = async (sessionId, answeredBy) => {
    const session = await prisma.voiceScreeningSession.findUnique({ where: { id: sessionId } });
    const response = new twilio.twiml.VoiceResponse();

    if (!session || TERMINAL_STATUSES.has(session.status)) {
        response.say('This screening call is no longer active. Thank you.');
        response.hangup();
        return response.toString();
    }

    if (String(answeredBy || '').toLowerCase().startsWith('machine')) {
        await prisma.voiceScreeningSession.update({
            where: { id: sessionId },
            data: { status: 'NO_ANSWER', failureReason: 'Voicemail or answering machine detected', completedAt: new Date() }
        });
        response.say('Hello. This is Ats calling about a job application. A recruiter may try again later. Thank you.');
        response.hangup();
        return response.toString();
    }

    const baseUrl = getPublicBaseUrl();
    const webSocketUrl = `${baseUrl.replace(/^http/i, 'ws')}/api/voice-screenings/conversation-relay`;
    const conversationLanguage = process.env.TWILIO_CONVERSATION_LANGUAGE || 'en-IN';
    const transcriptionProvider = process.env.TWILIO_TRANSCRIPTION_PROVIDER || 'Deepgram';
    const configuredSpeechTimeout = Number(process.env.TWILIO_SPEECH_TIMEOUT_MS || 700);
    const speechTimeout = Number.isFinite(configuredSpeechTimeout)
        ? Math.max(600, Math.min(5000, Math.round(configuredSpeechTimeout)))
        : 700;
    const connect = response.connect({
        action: `${baseUrl}/api/voice-screenings/connect-complete/${sessionId}`
    });
    const relay = connect.conversationRelay({
        url: webSocketUrl,
        welcomeGreeting: 'Hello. This is the Ats AI recruitment assistant calling about a job application. Are you free for a few basic screening questions?',
        welcomeGreetingInterruptible: 'speech',
        language: conversationLanguage,
        ttsLanguage: process.env.TWILIO_TTS_LANGUAGE || conversationLanguage,
        transcriptionLanguage: process.env.TWILIO_TRANSCRIPTION_LANGUAGE || conversationLanguage,
        ttsProvider: process.env.TWILIO_TTS_PROVIDER || 'ElevenLabs',
        transcriptionProvider,
        speechModel: process.env.TWILIO_SPEECH_MODEL || 'nova-3-general',
        speechTimeout,
        ...(transcriptionProvider.toLowerCase() === 'deepgram' ? { deepgramSmartFormat: true } : {}),
        ...(process.env.TWILIO_TTS_VOICE ? { voice: process.env.TWILIO_TTS_VOICE } : {})
    });
    relay.parameter({ name: 'voiceScreeningSessionId', value: sessionId });
    return response.toString();
};

const updateCallStatus = async (sessionId, payload) => {
    const session = await prisma.voiceScreeningSession.findUnique({ where: { id: sessionId } });
    if (!session) return null;

    const callStatus = String(payload.CallStatus || payload.callStatus || '').toLowerCase();
    const relayStatus = String(payload.SessionStatus || payload.sessionStatus || '').toLowerCase();
    const data = {};
    if (payload.CallSid && !session.twilioCallSid) data.twilioCallSid = payload.CallSid;

    if (!TERMINAL_STATUSES.has(session.status)) {
        if (relayStatus === 'failed') {
            Object.assign(data, {
                status: 'FAILED',
                completedAt: new Date(),
                failureReason: payload.ErrorMessage || payload.errorMessage || `ConversationRelay failed${payload.ErrorCode ? ` (${payload.ErrorCode})` : ''}`
            });
        }
        if (callStatus === 'initiated') data.status = 'INITIATED';
        if (callStatus === 'ringing') data.status = 'RINGING';
        if (callStatus === 'in-progress' || callStatus === 'answered') data.status = 'IN_PROGRESS';
        if (callStatus === 'busy') Object.assign(data, { status: 'BUSY', completedAt: new Date(), failureReason: 'Candidate line was busy' });
        if (callStatus === 'no-answer') Object.assign(data, { status: 'NO_ANSWER', completedAt: new Date(), failureReason: 'Candidate did not answer' });
        if (callStatus === 'failed' || callStatus === 'canceled') Object.assign(data, { status: callStatus.toUpperCase(), completedAt: new Date(), failureReason: payload.ErrorMessage || `Twilio call ${callStatus}` });
        if (callStatus === 'completed' && relayStatus !== 'failed' && !['COMPLETED', 'DECLINED', 'NOT_AVAILABLE'].includes(session.status)) {
            Object.assign(data, { status: 'FAILED', completedAt: new Date(), failureReason: 'Call ended before all screening questions were completed' });
        }
    }

    if (!Object.keys(data).length) return session;
    return prisma.voiceScreeningSession.update({ where: { id: sessionId }, data });
};

const appendActivity = (applicationId, action, details) => prisma.activityLog.create({
    data: { applicationId, action, details: JSON.stringify(details || {}) }
}).catch((error) => console.error(`[VoiceScreening] Failed to log ${action}:`, error.message));

const getKnownClarificationReply = ({ question, utterance, job }) => {
    const pendingQuestion = `${question?.question || ''} ${question?.spokenQuestion || ''}`;
    const asksForLocation = /\b(?:where(?:\s+to)?|which\s+(?:city|location|place)|what\s+(?:city|location|place))\b/i.test(utterance)
        && String(utterance || '').length < 140;
    const locationRelevant = /\b(?:relocat\w*|location|based|office|on[ -]?site|move)\b/i.test(pendingQuestion);
    if (!asksForLocation || !locationRelevant) return '';

    const location = String(job?.location || '').trim();
    if (location) {
        return `The role is based in ${location}. Would you be comfortable relocating there if needed?`;
    }
    return 'The exact location is not included in the job details I have, so the recruiter will need to clarify that. Would you be open to discussing relocation once they confirm the location?';
};

const conversationalTransition = (acknowledgement, nextQuestion, questionIndex) => {
    const safeAcknowledgement = String(acknowledgement || '').replace(/\s+/g, ' ').trim();
    const acknowledgementIsUsable = safeAcknowledgement
        && safeAcknowledgement.length <= 80
        && !safeAcknowledgement.includes('?');
    const fallbacks = ['Got it.', 'Thanks, I have noted that.', 'Understood.'];
    const opening = acknowledgementIsUsable
        ? safeAcknowledgement
        : fallbacks[questionIndex % fallbacks.length];
    return `${opening} ${nextQuestion}`;
};

const finishScreening = async ({ session, questions, answers, transcript }) => {
    const questionnaireAnswers = answers.map((answer) => ({
        question: answer.question,
        answer: [answer.answer, answer.followUpAnswer].filter(Boolean).join(' | Follow-up: '),
        type: answer.type || 'text',
        required: answer.required !== false,
        source: 'ai_voice_screening',
        summary: answer.answerSummary || null
    }));

    await prisma.$transaction([
        prisma.voiceScreeningSession.update({
            where: { id: session.id },
            data: {
                status: 'COMPLETED',
                answers: JSON.stringify(answers),
                transcript: JSON.stringify(transcript),
                completedAt: new Date()
            }
        }),
        prisma.application.update({
            where: { id: session.applicationId },
            data: { questionnaireAnswers: JSON.stringify(questionnaireAnswers) }
        })
    ]);

    const processed = await processScreening({
        candidateName: session.application.candidate?.name,
        jobTitle: session.application.job?.title,
        questions,
        answers
    });
    await prisma.voiceScreeningSession.update({
        where: { id: session.id },
        data: {
            processedData: JSON.stringify(processed),
            summary: processed.summary,
            score: processed.score
        }
    });
    await appendActivity(session.applicationId, 'voice_screening_completed', {
        voiceScreeningSessionId: session.id,
        score: processed.score,
        recommendation: processed.recommendation,
        answeredQuestions: answers.length
    });

    // Answers never re-score a resume-based application that already
    // has a score (services/screening/screeningAnswersArrived.js).
    const { onScreeningAnswersArrived } = require('./screening/screeningAnswersArrived');
    const { getScoringQueue } = require('./jobs');
    try {
        await onScreeningAnswersArrived(session.applicationId, {
            prisma,
            enqueueScore: (args) => getScoringQueue().enqueueScore(args),
            source: 'ai_voice_screening',
        });
    } catch (error) {
        console.error('[VoiceScreening] ATS scoring after screening failed:', error.message);
    }
};

const handleConversation = (socket) => {
    let context = null;
    let questions = [];
    let answers = [];
    let transcript = [];
    let questionIndex = 0;
    let awaitingAvailability = true;
    let awaitingFollowUp = false;
    let processing = false;
    let finished = false;
    let lastProcessingAcknowledgement = '';

    const nextProcessingAcknowledgement = () => {
        const choices = [
        'Okay.',
        'Understood.',
        'Thanks.',
        'All right.',
        'Got it.',
        'Sure.',
        'Noted.',
        'I understand.',
        'Acknowledged.'
        ];        
        const available = choices.filter((choice) => choice !== lastProcessingAcknowledgement);
        const selected = available[Math.floor(Math.random() * available.length)];
        lastProcessingAcknowledgement = selected;
        return selected;
    };

    const persist = async (data = {}) => {
        if (!context) return;
        await prisma.voiceScreeningSession.update({
            where: { id: context.id },
            data: {
                answers: JSON.stringify(answers),
                transcript: JSON.stringify(transcript),
                ...data
            }
        });
    };

    const sendText = async (text, options = {}) => {
        if (!text || socket.readyState !== WebSocket.OPEN) return;
        transcript.push({ speaker: 'ai', text, at: new Date().toISOString() });
        socket.send(JSON.stringify({
            type: 'text',
            token: text,
            last: true,
            interruptible: options.interruptible ?? true,
            preemptible: options.preemptible ?? true
        }));
        await persist();
    };

    const endAfterPlayback = (reasonCode, delayMs = 3500) => {
        setTimeout(() => {
            if (socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: 'end', handoffData: JSON.stringify({ reasonCode }) }));
            }
        }, delayMs);
    };

    socket.on('message', async (buffer) => {
        let message;
        try { message = JSON.parse(buffer.toString()); } catch { return; }

        if (message.type === 'setup') {
            try {
                const sessionId = message.customParameters?.voiceScreeningSessionId;
                context = await prisma.voiceScreeningSession.findUnique({
                    where: { id: sessionId },
                    include: { application: { include: { candidate: true, job: true } } }
                });
                if (!context || !ACTIVE_STATUSES.has(context.status)) {
                    socket.close(1008, 'Voice screening session is not active');
                    return;
                }
                questions = safeArray(context.questions);
                answers = safeArray(context.answers);
                transcript = safeArray(context.transcript);
                questionIndex = answers.length;
                await persist({
                    status: 'IN_PROGRESS',
                    twilioSessionSid: message.sessionId || null,
                    twilioCallSid: context.twilioCallSid || message.callSid || null,
                    startedAt: context.startedAt || new Date()
                });
            } catch (error) {
                console.error('[VoiceScreening] Session setup failed:', error.message);
                socket.close(1011, 'Unable to initialize screening session');
            }
            return;
        }

        if (message.type === 'error') {
            if (context) await persist({ status: 'FAILED', failureReason: message.description || 'ConversationRelay error', completedAt: new Date() });
            return;
        }

        if (message.type !== 'prompt' || message.last !== true || !context || processing || finished) return;
        const utterance = String(message.voicePrompt || '').trim();
        if (!utterance) return;
        processing = true;
        transcript.push({ speaker: 'candidate', text: utterance, at: new Date().toISOString() });

        try {
            if (awaitingAvailability) {
                const positive = /\b(yes|yeah|yep|sure|okay|ok|free|available|go ahead|continue|can talk)\b/i.test(utterance);
                const negative = /\b(no|not now|busy|later|call back|cannot|can't|do not|don't)\b/i.test(utterance);
                if (negative && !positive) {
                    awaitingAvailability = false;
                    finished = true;
                    await persist({ status: 'NOT_AVAILABLE', completedAt: new Date() });
                    await appendActivity(context.applicationId, 'voice_screening_not_available', { voiceScreeningSessionId: context.id });
                    await sendText('No problem. A recruiter from Ats can contact you at another time. Thank you.');
                    endAfterPlayback('candidate-not-available');
                    return;
                }
                if (!positive) {
                    await sendText('Just to confirm, are you available now for a few basic screening questions? Please say yes or no.');
                    return;
                }
                awaitingAvailability = false;
                if (!questions.length) {
                    finished = true;
                    await persist({ status: 'FAILED', failureReason: 'No screening questions configured', completedAt: new Date() });
                    await sendText('Thank you. There are no screening questions configured, so a recruiter will follow up with you.');
                    endAfterPlayback('no-questions');
                    return;
                }
                await sendText(`Great, thank you. I have ${questions.length} short questions. First, ${questions[0].spokenQuestion}`);
                return;
            }

            const question = questions[questionIndex];
            if (!question) return;

            if (/\b(stop|end (the )?call|not interested|do not continue|don't continue)\b/i.test(utterance)) {
                finished = true;
                await persist({ status: 'DECLINED', completedAt: new Date() });
                await appendActivity(context.applicationId, 'voice_screening_declined', { voiceScreeningSessionId: context.id });
                await sendText('Understood. I will stop the screening now. Thank you for your time.');
                endAfterPlayback('candidate-declined');
                return;
            }

            if (/\b(repeat|say that again|come again|did not hear|didn't hear)\b/i.test(utterance)) {
                const repeatedQuestion = awaitingFollowUp
                    ? answers[questionIndex]?.followUpQuestion
                    : question.spokenQuestion;
                await sendText(`Of course. ${repeatedQuestion}`);
                return;
            }

            const knownClarificationReply = getKnownClarificationReply({
                question,
                utterance,
                job: context.application.job
            });
            if (knownClarificationReply) {
                await sendText(knownClarificationReply);
                return;
            }

            const existingAnswer = answers[questionIndex];
            const askedQuestion = awaitingFollowUp
                ? existingAnswer?.followUpQuestion
                : question.spokenQuestion;
            await sendText(nextProcessingAcknowledgement(), { preemptible: false });
            const evaluation = await evaluateAnswer({
                question,
                askedQuestion,
                answer: utterance,
                originalAnswer: awaitingFollowUp ? existingAnswer?.answer : '',
                candidateName: context.application.candidate?.name,
                jobTitle: context.application.job?.title,
                jobLocation: context.application.job?.location,
                jobDescription: context.application.job?.description,
                resumeText: context.application.resumeText,
                allowFollowUp: !awaitingFollowUp
            });

            if (evaluation.isClarificationRequest) {
                const reply = evaluation.conversationReply
                    || `I do not have more detail about that in the job information available to me. ${askedQuestion}`;
                await sendText(reply);
                return;
            }

            let acknowledgement = evaluation.acknowledgement;
            if (awaitingFollowUp) {
                const followUpAnswer = evaluation.usefulAnswer || utterance;
                answers[questionIndex] = {
                    ...existingAnswer,
                    followUpAnswer,
                    answerSummary: [existingAnswer?.answer, followUpAnswer].filter(Boolean).join('; ')
                };
                awaitingFollowUp = false;
                questionIndex += 1;
            } else {
                answers[questionIndex] = {
                    questionId: question.id,
                    question: question.question,
                    spokenQuestion: question.spokenQuestion,
                    type: question.type,
                    required: question.required,
                    answer: evaluation.usefulAnswer || utterance,
                    answerSummary: evaluation.answerSummary,
                    ...(evaluation.shouldFollowUp ? { followUpQuestion: evaluation.followUpQuestion } : {})
                };
                if (evaluation.shouldFollowUp) {
                    awaitingFollowUp = true;
                    await persist();
                    await sendText(evaluation.followUpQuestion);
                    return;
                }
                questionIndex += 1;
            }

            await persist();
            if (questionIndex < questions.length) {
                await sendText(conversationalTransition(
                    acknowledgement,
                    questions[questionIndex].spokenQuestion,
                    questionIndex
                ));
                return;
            }

            finished = true;
            await sendText('Thanks, that covers everything I needed to ask. I will share your responses with the Ats recruiting team, and they will contact you about the next step. Have a good day.');
            finishScreening({ session: context, questions, answers, transcript }).catch((error) => (
                console.error('[VoiceScreening] Final processing failed:', error)
            ));
            endAfterPlayback('screening-completed', 5000);
        } catch (error) {
            console.error('[VoiceScreening] Conversation error:', error);
            await persist({ status: 'FAILED', failureReason: error.message, completedAt: new Date() }).catch(() => {});
            await sendText('I am sorry, a technical issue interrupted this screening. A recruiter from Ats will follow up with you.').catch(() => {});
            endAfterPlayback('technical-error');
        } finally {
            processing = false;
        }
    });
};

const attachConversationRelayServer = (httpServer) => {
    if (isDemoMode()) return;
    const webSocketServer = new WebSocketServer({ noServer: true });
    webSocketServer.on('connection', handleConversation);

    httpServer.on('upgrade', (request, socket, head) => {
        let pathname;
        try { pathname = new URL(request.url, 'http://localhost').pathname; } catch { return; }
        if (pathname !== '/api/voice-screenings/conversation-relay') return;

        const validateSignatures = process.env.TWILIO_VALIDATE_SIGNATURES !== 'false';
        if (validateSignatures) {
            try {
                const signature = request.headers['x-twilio-signature'];
                const publicUrl = `${getPublicBaseUrl().replace(/^http/i, 'ws')}${request.url}`;
                const valid = signature && twilio.validateRequest(requiredEnv('TWILIO_AUTH_TOKEN'), signature, publicUrl, {});
                if (!valid) {
                    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
                    socket.destroy();
                    return;
                }
            } catch (error) {
                console.error('[VoiceScreening] WebSocket validation failed:', error.message);
                socket.destroy();
                return;
            }
        }

        webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
            webSocketServer.emit('connection', webSocket, request);
        });
    });
};

module.exports = {
    TERMINAL_STATUSES,
    ACTIVE_STATUSES,
    normalizePhoneForTwilio,
    createOutboundCall,
    buildScreeningTwiML,
    updateCallStatus,
    attachConversationRelayServer,
    appendActivity,
    getKnownClarificationReply,
    conversationalTransition,
    // Exported for services/voiceScreeningLateAnswers.test.js.
    finishScreening
};
