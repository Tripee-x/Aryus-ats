import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import JDAutoFillModal from './JDAutoFillModal';

vi.mock('../api/apiClient', () => ({ default: { post: vi.fn() } }));
afterEach(cleanup);

const pick = (name) => {
    render(<JDAutoFillModal onClose={() => {}} onApply={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Upload File' }));
    const input = document.querySelector('input[type=file]');
    // Some browsers send no type for a Word file.
    fireEvent.change(input, { target: { files: [new File(['x'], name)] } });
    return input;
};

describe('job description file', () => {
    it.each(['role.pdf', 'Role.DOCX', 'role.txt', 'role.md'])('accepts %s', (name) => {
        expect(pick(name).accept.split(',')).toContain(name.slice(name.lastIndexOf('.')).toLowerCase());
        expect(screen.getByRole('button', { name: `Replace ${name}` })).toBeInTheDocument();
    });

    it('refuses an old Word file and says what to do', () => {
        expect(pick('role.doc').accept.split(',')).not.toContain('.doc');
        expect(screen.getByText(/Save an old \.doc file as \.docx or PDF/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Replace role.doc' })).toBeNull();
    });
});
