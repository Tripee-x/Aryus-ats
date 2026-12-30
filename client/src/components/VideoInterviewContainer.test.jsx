import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import VideoInterviewContainer from './VideoInterviewContainer';

const post = vi.fn();
const toast = vi.fn();
let recordings;
vi.mock('axios', () => ({ default: { post: (...args) => post(...args) } }));
vi.mock('../hooks/useDemoConfig', () => ({ knownDemoConfig: async () => ({ recordingOff: false }) }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../utils/proctoringSnapshots', () => ({ useProctoringSnapshots: () => {} }));
vi.mock('face-api.js', () => ({ nets: { tinyFaceDetector: { loadFromUri: async () => {} }, faceLandmark68TinyNet: { loadFromUri: async () => {} } } }));
vi.mock('../utils/answerRecorder', async (original) => ({
    ...(await original()),
    createAnswerRecorder: () => {
        let finish;
        const recording = {
            finished: new Promise((resolve) => { finish = resolve; }),
            start: vi.fn(),
            stop: () => finish({ blob: new Blob([new Uint8Array(5000)], { type: 'video/webm' }), kind: 'video', bytes: 5000, seconds: 12, limitReached: false }),
            cancel: vi.fn(),
        };
        recordings.push(recording);
        return recording;
    },
}));

const track = (kind) => ({ kind, readyState: 'live', stop: vi.fn() });
const submits = () => post.mock.calls.filter(([url]) => url.endsWith('/video/submit')).map(([, form]) => Object.fromEntries([...form.entries()]));
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function mount() {
    render(<MemoryRouter initialEntries={['/record/iv1?autostart=1']}><VideoInterviewContainer interviewId="iv1" /></MemoryRouter>);
    await settle();
}
const answerIt = async () => {
    fireEvent.click(screen.getByText('Start answering now'));
    await settle();
    fireEvent.click(screen.getByText(/Stop & Submit Early/));
    await settle();
};

beforeEach(() => {
    vi.useFakeTimers();
    recordings = [];
    post.mockReset();
    toast.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const tracks = [track('video'), track('audio')];
    const stream = { getTracks: () => tracks, getVideoTracks: () => [tracks[0]], getAudioTracks: () => [tracks[1]] };
    vi.stubGlobal('navigator', { ...navigator, userAgent: 'test', mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const firstQuestion = { data: { question: 'Q one', roundNumber: 1, totalRounds: 2 } };

describe('video round', () => {
    it('sends each answer with its own round and question when recording starts by itself', async () => {
        post.mockImplementation(async (url) => (url.endsWith('/init') ? firstQuestion
            : { data: { complete: false, nextQuestion: 'Q two', nextRoundNumber: 2 } }));
        await mount();
        // No speech synthesis here, so recording starts straight after the pause.
        await settle(600);
        fireEvent.click(screen.getByText(/Stop & Submit Early/));
        await settle();
        await settle(600);
        fireEvent.click(screen.getByText(/Stop & Submit Early/));
        await settle();
        expect(submits().map(({ roundNumber, questionText }) => [roundNumber, questionText])).toEqual([['1', 'Q one'], ['2', 'Q two']]);
    });

    it('keeps an answer that could not be sent and sends the same recording again', async () => {
        let online = false;
        post.mockImplementation(async (url) => {
            if (url.endsWith('/init')) return firstQuestion;
            if (!online) throw Object.assign(new Error('x'), { response: { status: 429, data: { error: 'Too many requests.' } } });
            return { data: { complete: false, nextQuestion: 'Q two', nextRoundNumber: 2 } };
        });
        await mount();
        await answerIt();
        expect(screen.getByText('Your answer has not been sent')).toBeInTheDocument();
        expect(screen.getByText('Too many requests.')).toBeInTheDocument();
        expect(screen.getByText(/00:12, 5 KB/)).toBeInTheDocument();
        online = true;
        fireEvent.click(screen.getByText('Send answer again'));
        await settle();
        expect(submits()).toHaveLength(2);
        expect(submits()[1].video.size).toBe(5000);
        expect(screen.getByText('"Q two"')).toBeInTheDocument();
    });

    it('does not send twice when the first try reached the server but its reply was lost', async () => {
        let saved = false;
        post.mockImplementation(async (url) => {
            if (url.endsWith('/init')) return saved ? { data: { question: 'Q two', roundNumber: 2, totalRounds: 2 } } : firstQuestion;
            saved = true;
            throw new Error('Network Error');
        });
        await mount();
        await answerIt();
        fireEvent.click(screen.getByText('Send answer again'));
        await settle();
        expect(submits()).toHaveLength(1);
        expect(screen.getByText('"Q two"')).toBeInTheDocument();
    });

    it('does not blame the microphone when the transcript failed on our side', async () => {
        post.mockImplementation(async (url) => (url.endsWith('/init') ? firstQuestion
            : { data: { complete: false, nextQuestion: 'Q two', nextRoundNumber: 2, audioStatus: 'not_transcribed' } }));
        await mount();
        await answerIt();
        const messages = toast.mock.calls.map(([text]) => text);
        expect(messages).toContain('Your answer was saved. The transcript is not available.');
        expect(messages.join(' ')).not.toMatch(/microphone|louder/);
        expect(screen.getByText('"Q two"')).toBeInTheDocument();
    });

    it('explains a round that cannot start and offers another try', async () => {
        post.mockRejectedValue({ response: { status: 503, data: { error: 'AI is off in this demo.' } } });
        await mount();
        expect(screen.getByRole('alert')).toHaveTextContent('AI is off in this demo.');
        post.mockResolvedValue(firstQuestion);
        fireEvent.click(screen.getByText('Try again'));
        await settle();
        expect(screen.getByText('"Q one"')).toBeInTheDocument();
    });
});
