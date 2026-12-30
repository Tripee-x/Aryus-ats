# Twilio AI Voice Screening Setup

This feature applies only to applications created through the staff resume-upload flow (`submissionSource = staff_submission`). Uploading a resume never calls the candidate automatically. A recruiter must open the application and click **Approve & Call Candidate**.

## 1. Twilio account setup

1. Create or upgrade a Twilio account and copy the Account SID and Auth Token from the Twilio Console.
2. Buy a voice-capable Twilio phone number that can make calls to your candidate countries.
3. Enable the required Voice geographic permissions in Twilio.
4. Complete Twilio ConversationRelay onboarding and accept the Predictive and Generative AI/ML Features Addendum.
5. For Indian candidates, confirm the production calling and consent approach with Twilio. Twilio currently documents that calls to India originate from international, non-Indian Twilio numbers.

No inbound-number webhook needs to be configured in the Twilio Console. Ats creates outbound calls through the REST API and supplies the webhook URLs per call.

## 2. Server environment variables

Add these variables to the server environment (for example Vercel project settings):

```env
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_twilio_auth_token
TWILIO_PHONE_NUMBER=+1xxxxxxxxxx

# Public HTTPS URL of the deployed backend, without a trailing slash.
PUBLIC_BASE_URL=https://your-deployment.example

# ConversationRelay defaults. These can be changed after voice testing.
TWILIO_CONVERSATION_LANGUAGE=en-IN
TWILIO_TTS_LANGUAGE=en-IN
TWILIO_TRANSCRIPTION_LANGUAGE=en-IN
TWILIO_TTS_PROVIDER=ElevenLabs
TWILIO_TRANSCRIPTION_PROVIDER=Deepgram
TWILIO_SPEECH_MODEL=nova-3-general
TWILIO_SPEECH_TIMEOUT_MS=700
# Twilio's default ElevenLabs Indian-English voice.
TWILIO_TTS_VOICE=mCQMfsqGDT6IDkEKR20a

TWILIO_CALL_TIMEOUT_SECONDS=30
TWILIO_VALIDATE_SIGNATURES=true
```

The calls also need an AI key, because Ats uses a Groq/OpenAI-compatible model to adapt questions, decide whether a clarification is needed, and process the answers:

```env
GROQ_API_KEY=your_groq_api_key
```

Never put the Account SID, Auth Token, phone number credentials, or AI key in `VITE_` variables, which are compiled into the browser bundle. They belong only in the server environment.

For local webhook testing, expose the server's port (`PORT`) through an HTTPS tunnel and set `PUBLIC_BASE_URL` to that tunnel URL. Signature validation should remain enabled. If a tunnel rewrites the public URL and blocks local testing, `TWILIO_VALIDATE_SIGNATURES=false` may be used only temporarily in local development; never use that setting in production.

## 3. Database deployment

The Prisma schema adds `VoiceScreeningSession`. On deployment, run the migrations:

```bash
npm run db:deploy
```

Migrations live in `server/prisma/migrations/`; see [DEPLOYMENT.md](../DEPLOYMENT.md).

## 4. Recruiter workflow

1. Staff opens **Upload Resumes** and uploads the PDF.
2. Ats extracts the candidate name, email, and phone from the resume. Staff verifies/corrects the phone.
3. Staff chooses either **Staff fills answers now** or **Collect answers by AI call**.
4. Manually entered required answers start ATS scoring immediately after submission.
5. For the call option, the application is submitted with its ATS score pending; no call happens automatically.
6. A recruiter opens the application, reviews it, and clicks **Approve & Call Candidate**.
7. Twilio calls the saved phone number. Ats introduces itself and asks whether the candidate is free.
8. If the candidate agrees, the AI asks the configured screening questions, answers relevant candidate clarifications, and stores only the useful answer content.
9. Answers are written to both the voice-screening record and `Application.questionnaireAnswers`. ATS scoring starts only after the screening completes.
10. The application page displays call status, answers, summary, ATS score, recommendation, and failure/no-answer reason.

## 5. Production checklist

- Obtain and record permission to contact the candidate before the recruiter starts the call.
- Keep the AI identity disclosure in the greeting.
- Do not enable call recording without adding the appropriate consent disclosure and retention policy.
- Test phone formatting, voicemail, busy, no-answer, interruption, and WebSocket disconnection cases.
- Start with internal/test phone numbers, then a small candidate pilot.
