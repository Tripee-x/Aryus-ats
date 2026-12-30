import { useEffect, useState } from 'react';
import axios from 'axios';
import { API_BASE } from '../api/apiBase';

// `loaded` is false until the server has answered, for pages that differ in the demo.
const DEMO_PENDING = { loaded: false, demoMode: false, recordingOff: false, liveAi: true, notice: '', hiddenModules: [], accounts: [] };
const DEMO_OFF = { ...DEMO_PENDING, loaded: true };

let request = null;
let loaded = null;
const waiting = new Set(); // components on the page, told when a later request succeeds

// One request per page load, shared by every component. Rejects when the server gave
// no answer; the next caller then asks again.
export function knownDemoConfig() {
    request ??= axios.get(`${API_BASE}/demo/config`)
        .then(({ data }) => {
            loaded = data?.demoMode === true
                ? { ...DEMO_OFF, ...data, recordingOff: data.cameraDisabled !== false, hiddenModules: data.hiddenModules || [], accounts: data.accounts || [] }
                : DEMO_OFF;
            waiting.forEach((show) => show(loaded));
            return loaded;
        })
        .catch((err) => { request = null; throw err; });
    return request;
}

export default function useDemoConfig() {
    const [config, setConfig] = useState(loaded || DEMO_PENDING);
    useEffect(() => {
        let active = true;
        waiting.add(setConfig);
        // A failure reads as "not a demo", so nothing demo-related can appear by accident.
        knownDemoConfig().catch(() => DEMO_OFF).then((next) => { if (active) setConfig(next); });
        return () => { active = false; waiting.delete(setConfig); };
    }, []);
    return config;
}

// For code outside React. False until the server has answered.
export const isDemoMode = () => loaded?.demoMode === true;

// True in the demo, where the camera, microphone and screen are never used (utils/recording.js),
// so there is no video round either and the forms leave it out.
export const useRecordingOff = () => useDemoConfig().recordingOff;

// The email form: in the demo, /login itself is the role picker.
export const useEmailSignInPath = () => (useDemoConfig().demoMode ? '/login?with=email' : '/login');

// The server's DEMO_* codes carry a sentence written for the visitor.
export const isDemoError = (err) => String(err?.response?.data?.code || '').startsWith('DEMO_');
