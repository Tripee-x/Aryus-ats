// Keeps the pre-interview device stream alive while React changes routes.
// MediaStream objects cannot be serialized into navigation state, but they can
// safely be handed off while the SPA remains loaded.
let pendingStream = null;

export const handoffInterviewMediaStream = (stream) => {
    pendingStream = stream || null;
};

export const takeInterviewMediaStream = () => {
    const stream = pendingStream;
    pendingStream = null;
    return stream;
};

export const clearInterviewMediaStream = () => {
    if (pendingStream) {
        pendingStream.getTracks().forEach((track) => track.stop());
        pendingStream = null;
    }
};
