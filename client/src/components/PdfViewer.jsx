import useAuthedFileUrl from '../hooks/useAuthedFileUrl';

export default function PdfViewer({ url, title = 'PDF Preview', height = 820 }) {
    // Resolves a protected /api/files/... resume URL into a same-origin blob:
    // URL (fetched with the app's own auth token) that <object>/<a> can load
    // directly — a plain browser-native load of that URL 401s with nothing to
    // show, because it never carries the Bearer header apiClient attaches. An
    // external URL (e.g. Cloudinary) passes through this hook unchanged.
    const { url: resolvedUrl, loading, error } = useAuthedFileUrl(url);

    if (!url) {
        return (
            <div style={{ color: '#9ca3af', fontSize: '0.84rem' }}>
                PDF preview is unavailable for this file.
            </div>
        );
    }

    if (loading) {
        return (
            <div style={{ color: '#64748b', fontSize: '0.84rem', padding: '20px 0' }}>
                Loading {title.toLowerCase()}…
            </div>
        );
    }

    if (error || !resolvedUrl) {
        return (
            <div style={{ color: '#b91c1c', fontSize: '0.84rem', padding: '20px 0' }}>
                {error || 'Could not load this file.'}
            </div>
        );
    }

    const viewerUrl = `${resolvedUrl}#toolbar=1&navpanes=0&scrollbar=1&view=FitH`;

    return (
        <div style={{
            border: '1px solid #dbe2ea',
            borderRadius: 18,
            overflow: 'hidden',
            background: 'linear-gradient(180deg, rgba(255,255,255,0.9), rgba(244,247,251,0.96))',
            boxShadow: '0 18px 40px rgba(148, 163, 184, 0.16)'
        }}>
            <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                padding: '12px 16px',
                borderBottom: '1px solid rgba(219, 226, 234, 0.85)',
                background: 'rgba(255,255,255,0.72)',
                backdropFilter: 'blur(16px)'
            }}>
                <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#0f172a' }}>{title}</div>
                <div style={{ display: 'flex', gap: 8 }}>
                    <a href={resolvedUrl} target="_blank" rel="noreferrer" className="ats-btn ats-btn-secondary ats-btn-sm">Open</a>
                    <a href={resolvedUrl} target="_blank" rel="noreferrer" download className="ats-btn ats-btn-secondary ats-btn-sm">Download</a>
                </div>
            </div>
            <object data={viewerUrl} type="application/pdf" style={{ width: '100%', height, display: 'block', background: '#fff' }}>
                <div style={{ padding: 20, color: '#475569', lineHeight: 1.6 }}>
                    This browser could not render the PDF inline.
                    <div style={{ marginTop: 12 }}>
                        <a href={resolvedUrl} target="_blank" rel="noreferrer" className="ats-btn ats-btn-secondary ats-btn-sm">Open PDF</a>
                    </div>
                </div>
            </object>
        </div>
    );
}
