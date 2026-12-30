import apiClient from '../api/apiClient';
export async function downloadResumeFile(candidate, version = null) {
    try {
        const resumeId = candidate.resumeCandidateId || candidate.id;
        const response = await apiClient.get('/ats/client-pool/resumes/' + encodeURIComponent(resumeId) + '/download', {
            responseType: 'blob',
            params: version?.hash ? { hash: version.hash } : {}
        });
        const url = URL.createObjectURL(response.data);
        const link = document.createElement('a');
        link.href = url;
        let filename = version?.hash
            ? `additional-resume.${version.extension || 'pdf'}`
            : (candidate.resumeFile ? candidate.resumeFile.split(/[\\/]/).pop() : `${(candidate.name || 'candidate').replace(/[^a-zA-Z0-9_-]/g, '_')}_Resume.pdf`);
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
    } catch {
        throw new Error('Could not download this resume. Please retry.');
    }
}

