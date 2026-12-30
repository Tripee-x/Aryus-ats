import axios from 'axios';
import { API_BASE } from './apiBase';
import { installReadableErrors } from '../utils/uploadLimits';
import { isDemoMode } from '../hooks/useDemoConfig';

const apiClient = axios.create({
    baseURL: API_BASE,
    headers: { 'Content-Type': 'application/json' }
});

installReadableErrors(apiClient);

// Attach JWT token to every request
apiClient.interceptors.request.use((config) => {
    const token = localStorage.getItem('token');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
});

// Handle 401 globally
apiClient.interceptors.response.use(
    (response) => response,
    async (error) => {
        // A failed file download carries its JSON error as a Blob: unpack it, so
        // pages can read `response.data.error` as they do everywhere else.
        if (error.response?.data instanceof Blob) {
            error.response.data = await error.response.data.text().then(JSON.parse).catch(() => ({}));
        }
        if (error.response?.status === 401) {
            localStorage.clear();
            // In the demo, choosing a role again returns to this page.
            const { pathname, search } = window.location;
            window.location.href = isDemoMode() ? `/demo?redirect=${encodeURIComponent(pathname + search)}` : '/login';
        }
        return Promise.reject(error);
    }
);

// ─── Companies ─────────────────────────────────────────────────────────────────
export const getCompanies = () => apiClient.get('/companies');
export const createCompany = (data) => apiClient.post('/companies', data);
export const getCompany = (id) => apiClient.get(`/companies/${id}`);
export const updateCompany = (id, data) => apiClient.put(`/companies/${id}`, data);
export const updateCompanyStatus = (id, status) => apiClient.patch(`/companies/${id}/status`, { status });
export const uploadCompanyDocument = (id, formData) =>
    apiClient.post(`/companies/${id}/documents`, formData, { headers: { 'Content-Type': 'multipart/form-data' } });
export const deleteCompanyDocument = (id, docId) => apiClient.delete(`/companies/${id}/documents/${docId}`);

// ─── Company Groups ─────────────────────────────────────────────────────────────
export const getCompanyGroups = (companyId) => apiClient.get(`/companies/${companyId}/groups`);
export const createCompanyGroup = (companyId, data) => apiClient.post(`/companies/${companyId}/groups`, data);

// ─── Company SPOCs ─────────────────────────────────────────────────────────────
export const getCompanySpocs = (companyId, params) => apiClient.get(`/companies/${companyId}/spocs`, { params });
export const createCompanySpoc = (companyId, data) => apiClient.post(`/companies/${companyId}/spocs`, data);
export const updateCompanySpoc = (companyId, spocId, data) => apiClient.put(`/companies/${companyId}/spocs/${spocId}`, data);
export const deactivateCompanySpoc = async (companyId, spocId) => {
    try {
        return await apiClient.patch(`/companies/${companyId}/spocs/${spocId}/deactivate`);
    } catch (err) {
        if (err.response?.status === 404) {
            return await apiClient.delete(`/companies/${companyId}/spocs/${spocId}`);
        }
        throw err;
    }
};
export const activateCompanySpoc = async (companyId, spocId) => {
    try {
        return await apiClient.patch(`/companies/${companyId}/spocs/${spocId}/activate`);
    } catch (err) {
        if (err.response?.status === 404) {
            return await apiClient.post(`/companies/${companyId}/spocs/${spocId}/activate`);
        }
        throw err;
    }
};
export const deleteCompanySpoc = (companyId, spocId) => apiClient.delete(`/companies/${companyId}/spocs/${spocId}`);
export const resendCompanySpocCredentials = (companyId, spocId) => apiClient.post(`/companies/${companyId}/spocs/${spocId}/resend-credentials`);

// ─── Work Orders ───────────────────────────────────────────────────────────────
export const getWorkOrders = (params) => apiClient.get('/work-orders', { params });
export const createWorkOrder = (data) => apiClient.post('/work-orders', data);
export const getWorkOrder = (id) => apiClient.get(`/work-orders/${id}`);
export const updateWorkOrder = (id, data) => apiClient.put(`/work-orders/${id}`, data);
export const uploadAgreement = (id, formData) =>
    apiClient.post(`/work-orders/${id}/agreement`, formData, { headers: { 'Content-Type': 'multipart/form-data' } });
export const signWorkOrder = (id) => apiClient.patch(`/work-orders/${id}/sign`);

// ─── Client Feedback ──────────────────────────────────────────────────────────
export const submitClientFeedback = (appId, data) => apiClient.post(`/applications/${appId}/client-feedback`, data);
export const getClientFeedback = (appId) => apiClient.get(`/applications/${appId}/client-feedback`);

// ─── Volume Hiring ────────────────────────────────────────────────────────────
export const parseVolumeExcel = (formData) =>
    apiClient.post('/volume-hiring/parse-excel', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
export const commitVolumeImport = (data) => apiClient.post('/volume-hiring/commit-import', data);
export const getVolumeCandidates = (params) => apiClient.get('/volume-hiring/candidates', { params });
export const exportVolumeExcel = (data) =>
    apiClient.post('/volume-hiring/export-excel', data, { responseType: 'blob' });

// ─── Analytics ────────────────────────────────────────────────────────────────
export const getAnalytics = () => apiClient.get('/admin/analytics');

export default apiClient;
