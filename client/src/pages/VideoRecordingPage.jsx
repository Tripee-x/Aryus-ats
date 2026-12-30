
import { Link, useParams } from 'react-router-dom';
import VideoInterviewContainer from '../components/VideoInterviewContainer';
import useDemoConfig from '../hooks/useDemoConfig';
import { dashboardPath } from '../utils/dashboardPath';

const VideoRecordingPage = () => {
    const { loaded, recordingOff } = useDemoConfig();
    // Rely on route params as primary source for interviewId
    const { interviewId } = useParams();

    // Fallback to localStorage if needed, but route param should be robust
    const effectiveInterviewId = interviewId || localStorage.getItem('currentInterviewId');

    if (!effectiveInterviewId) {
        return <div className="p-8 text-center text-red-500">Error: No active interview found. Please start over.</div>;
    }

    if (!loaded) return <div className="p-8 text-center text-slate-500 text-sm">Loading the video round...</div>;
    if (recordingOff) {
        return (
            <div className="max-w-md mx-auto px-5 py-20 text-center">
                <h1 className="text-lg font-black text-slate-900 mb-2">The video round is off in this demo</h1>
                <p className="text-sm text-slate-600 mb-6">Your camera and microphone are not used, and no picture or sound is recorded.</p>
                <Link to={dashboardPath()} className="inline-flex items-center h-10 px-4 rounded-xl bg-indigo-600 text-white text-sm font-semibold">Back to dashboard</Link>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-gray-50 pt-20">
            <VideoInterviewContainer interviewId={effectiveInterviewId} />
        </div>
    );
};

export default VideoRecordingPage;
