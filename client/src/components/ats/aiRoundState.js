import { formatISTDateTime } from '../../utils/dateUtils';

// What the AI interview tab says while there is no report to show.
export function aiRoundStateOf(assignment) {
    if (!assignment) {
        return {
            title: 'AI Assessment Not Yet Assigned',
            text: 'Configure interview questions and forward this candidate for the AI assessment round. The candidate will receive a secure interview invitation link.',
        };
    }
    const until = assignment.completeBy ? formatISTDateTime(assignment.completeBy) : '';
    if (assignment.status === 'COMPLETED') {
        return { title: 'AI Assessment Completed', text: 'The candidate has finished the assessment. The report opens here once it can be shown to you.' };
    }
    if (assignment.expired) {
        return { title: 'AI Assessment Not Completed In Time', text: `The time to complete it ran out${until ? ` on ${until}` : ''}.` };
    }
    if (assignment.interview?.id) {
        return { title: 'AI Assessment In Progress', text: `The candidate has started. The report appears here when they finish${until ? `; they have until ${until}` : ''}.` };
    }
    return { title: 'AI Assessment Assigned', text: `The candidate has not started yet${until ? ` and has until ${until}` : ''}.` };
}
