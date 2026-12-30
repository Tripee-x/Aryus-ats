import { useEffect, useState } from 'react';
import apiClient from '../api/apiClient';

const NONE = [];

// The applicants for a set of filters. Each new `filters` object loads the list
// again, and only the answer to the latest one is used.
export default function useApplicantList(filters) {
    const [result, setResult] = useState({ filters: null, rows: NONE, error: '' });

    useEffect(() => {
        let active = true;
        const includeRejected = Boolean(filters.includeRejected || filters.status === 'rejected' || filters.status === 'closed');
        const params = Object.fromEntries(Object.entries({ ...filters, includeRejected })
            .filter(([, value]) => value !== '' && value !== null && value !== undefined));

        apiClient.get(filters.jobId ? `/applications/job/${filters.jobId}` : '/applications/all', { params })
            .then((res) => {
                const rows = Array.isArray(res.data) ? res.data : NONE;
                return { rows: includeRejected ? rows : rows.filter((app) => app.status !== 'rejected' && app.companySelectionStatus !== 'rejected'), error: '' };
            })
            .catch((err) => ({ rows: NONE, error: err.response?.data?.error || 'Applicants could not be loaded. Please check your connection and try again.' }))
            .then((next) => { if (active) setResult({ filters, ...next }); });
        return () => { active = false; };
    }, [filters]);

    const loading = result.filters !== filters;
    return { applications: result.rows, loading, error: loading ? '' : result.error };
}
