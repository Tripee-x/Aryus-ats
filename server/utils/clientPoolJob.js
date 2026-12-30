// A job is matched against the client pool only when its pipeline configuration says so.
function jobConfig(job) {
    try { return typeof job.pipelineConfig === 'string' ? JSON.parse(job.pipelineConfig) || {} : job.pipelineConfig || {}; }
    catch { return {}; }
}
const isClientPoolJob = job => jobConfig(job).recommendationPool === 'client_pool';
const preservePool = (job, config) => jobConfig(job).recommendationPool === 'client_pool' ? { ...config, recommendationPool: 'client_pool' } : config;
module.exports = { isClientPoolJob, preservePool };
