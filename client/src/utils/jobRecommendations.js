export const isClientPoolJob = job => {
    let config = {};
    try { config = typeof job?.pipelineConfig === 'string' ? JSON.parse(job.pipelineConfig) : job?.pipelineConfig || {}; } catch { /* Legacy job. */ }
    return config?.recommendationPool === 'client_pool';
};
