import { useEffect, useState } from 'react';
import apiClient from '../api/apiClient';

const NONE = [];

// The 'groups' or 'spocs' of a company, for a form where the company can change.
// Rows of the previous company are never shown for the new one.
export default function useCompanyList(companyId, kind) {
    const [loaded, setLoaded] = useState({ companyId: '', rows: NONE });

    useEffect(() => {
        if (!companyId) return undefined;
        let active = true;
        apiClient.get(`/companies/${companyId}/${kind}`)
            .then((res) => res.data || NONE, () => NONE)
            .then((rows) => { if (active) setLoaded({ companyId, rows }); });
        return () => { active = false; };
    }, [companyId, kind]);

    const ready = Boolean(companyId) && loaded.companyId === companyId;
    return { rows: ready ? loaded.rows : NONE, loading: Boolean(companyId) && !ready };
}
