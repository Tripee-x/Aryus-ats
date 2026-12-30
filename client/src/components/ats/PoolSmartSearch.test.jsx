import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom';

// A plain function rather than vi.fn: on vitest 5.0.1 a spy that records a
// rejection fails the test even when the component handled it.
const calls = [];
let respond = async () => ({ data: {} });
vi.mock('../../api/apiClient', () => ({ default: { post: (...args) => { calls.push(args); return respond(...args); } } }));

import PoolSmartSearch from './PoolSmartSearch';

const spec = { role: 'developer', skills: ['Java', 'Kafka'], preferredSkills: [], minExperience: 5, maxExperience: null, locations: ['Pune'], employers: [] };
const response = (overrides = {}) => ({ data: {
    parsedBy: 'model', spec, total: 1, poolTotal: 10,
    interpretation: {
        role: 'developer',
        skills: [{ label: 'Java', inPool: true, variants: [] }, { label: 'Kafka', inPool: true, variants: ['Apache Kafka'] }],
        preferredSkills: [], minExperience: 5, maxExperience: null, locations: ['Pune'], employers: [],
    },
    candidates: [{ id: 'a', origin: 'resume', name: 'Asha Rao', designation: 'Java Developer', location: 'Pune',
        searchMatch: { matched: ['Java'], missing: ['Kafka'] }, checks: {} }],
    ...overrides,
} });

describe('PoolSmartSearch', () => {
    beforeEach(() => { calls.length = 0; });

    it('shows how the query was read and which searched skills each candidate has', async () => {
        respond = async () => response();
        render(<PoolSmartSearch onView={() => {}} onDownload={() => {}} />);
        fireEvent.change(screen.getByLabelText(/describe the candidate/i), { target: { value: 'java devs in pune with kafka 5+ yrs' } });
        fireEvent.click(screen.getByRole('button', { name: /search/i }));

        expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
        expect(calls[0].slice(0, 2)).toEqual(['/ats/client-pool/search', { query: 'java devs in pune with kafka 5+ yrs' }]);
        expect(screen.getByText(/Skill: Kafka \(also Apache Kafka\)/)).toBeInTheDocument();
        expect(screen.getByText('5+ years')).toBeInTheDocument();
        expect(screen.getByTitle('Kafka not found on this profile')).toBeInTheDocument();
    });

    it('removing a condition re-runs the edited reading, not the text', async () => {
        respond = async () => response();
        render(<PoolSmartSearch onView={() => {}} onDownload={() => {}} />);
        fireEvent.click(screen.getByRole('button', { name: /Java developers in Pune/ }));
        fireEvent.click(await screen.findByRole('button', { name: /In Pune/ }));

        await waitFor(() => expect(calls).toHaveLength(2));
        expect(calls[1][1]).toEqual({ spec: { ...spec, locations: [] } });
    });

    it('says when the AI reader was unavailable and when a skill is absent from the pool', async () => {
        const data = response().data;
        respond = async () => ({ data: { ...data, parsedBy: 'rules',
            interpretation: { ...data.interpretation, skills: [{ label: 'Scala', inPool: false, variants: [] }] } } });
        render(<PoolSmartSearch onView={() => {}} onDownload={() => {}} />);
        fireEvent.click(screen.getByRole('button', { name: /CATIA designers/ }));

        expect(await screen.findByText(/AI reader was unavailable/)).toBeInTheDocument();
        expect(screen.getByText(/No one in the pool lists Scala/)).toBeInTheDocument();
    });

    it("shows the server's explanation when a search cannot run", async () => {
        // axios rejects with an Error carrying the response.
        respond = async () => {
            throw Object.assign(new Error('Request failed with status code 422'),
                { response: { status: 422, data: { error: "That search didn't name a role." } } });
        };
        render(<PoolSmartSearch onView={() => {}} onDownload={() => {}} />);
        fireEvent.change(screen.getByLabelText(/describe the candidate/i), { target: { value: 'good people' } });
        fireEvent.submit(screen.getByLabelText(/describe the candidate/i).closest('form'));

        expect(await screen.findByRole('alert')).toHaveTextContent("That search didn't name a role.");
    });
});
