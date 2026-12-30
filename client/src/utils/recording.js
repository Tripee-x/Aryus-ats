import { knownDemoConfig } from '../hooks/useDemoConfig';

// The only file that may ask the browser for the camera, microphone or screen
// (recording.test.js checks that). In the demo every visitor can open the staff
// pages, so nothing a device records may leave it: the browser is not even asked.
export class RecordingOffError extends Error {
    constructor(message, demo) {
        super(message);
        this.name = 'RecordingOffError';
        this.demo = demo;
    }
}

// Without an answer from the server it is not known whether this is the demo, so the devices stay off.
async function assertRecordingAllowed() {
    let config;
    try {
        config = await knownDemoConfig();
    } catch {
        throw new RecordingOffError('The server could not be reached, so your camera and microphone were not switched on. Please try again.', false);
    }
    if (config.recordingOff) throw new RecordingOffError('Camera, microphone and screen are off in this demo.', true);
}

export async function openMedia(constraints) {
    await assertRecordingAllowed();
    if (navigator.mediaDevices?.getUserMedia) return navigator.mediaDevices.getUserMedia(constraints);
    // Older browsers and some plain HTTP pages only have the callback form.
    const legacy = navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia || navigator.msGetUserMedia;
    if (legacy) return new Promise((resolve, reject) => legacy.call(navigator, constraints, resolve, reject));
    throw Object.assign(new Error('MediaDevices not available'), { name: 'MediaDevicesUnavailable' });
}

export async function openScreen(constraints) {
    await assertRecordingAllowed();
    return navigator.mediaDevices.getDisplayMedia(constraints);
}
