import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import SearchableDropdown from './SearchableDropdown';

afterEach(cleanup);
const props = { options: ['React', 'Rust', 'Go'], onChange: () => {}, placeholder: 'Skill' };
const input = () => screen.getByPlaceholderText('Skill');

describe('SearchableDropdown', () => {
    it('shows the value its parent sets, and keeps typed text until that value changes', () => {
        const { rerender } = render(<SearchableDropdown {...props} value="React" />);
        expect(input()).toHaveValue('React');
        fireEvent.change(input(), { target: { value: 'Ru' } });
        expect(input()).toHaveValue('Ru');
        rerender(<SearchableDropdown {...props} value="Go" />);
        expect(input()).toHaveValue('Go');
    });

    it('closes when it is disabled and stays closed when it is enabled again', () => {
        const { rerender } = render(<SearchableDropdown {...props} value="" />);
        fireEvent.focus(input());
        expect(screen.getByText('Rust')).toBeInTheDocument();
        rerender(<SearchableDropdown {...props} value="" disabled />);
        expect(screen.queryByText('Rust')).toBeNull();
        rerender(<SearchableDropdown {...props} value="" />);
        expect(screen.queryByText('Rust')).toBeNull();
    });
});
