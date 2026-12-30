import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import JobCompanyMismatch from './JobCompanyMismatch';

afterEach(cleanup);

it('names both companies and offers the change when the user may post for the other one', () => {
    const onUse = vi.fn();
    render(<JobCompanyMismatch named={{ name: 'Example Labs', id: 'c2' }} selectedId="c1" selectedName="Sample Payments" onUse={onUse} />);
    expect(screen.getByRole('alert').textContent).toMatch(/names Example Labs, but this job is set to Sample Payments/);
    fireEvent.click(screen.getByRole('button', { name: 'Change to Example Labs' }));
    expect(onUse).toHaveBeenCalledWith('c2');
});

it('only warns when the company cannot be chosen', () => {
    render(<JobCompanyMismatch named={{ name: 'Example Labs', id: null }} selectedId="c1" selectedName="Sample Payments" onUse={() => {}} />);
    expect(screen.getByRole('alert').textContent).toMatch(/Please check/);
    expect(screen.queryByRole('button')).toBeNull();
});

it.each([
    [null],
    [{ name: 'Sample Payments', id: 'c1' }],
    [{ name: 'SAMPLE  payments', id: null }],
])('says nothing for %j', (named) => {
    render(<JobCompanyMismatch named={named} selectedId="c1" selectedName="Sample Payments" />);
    expect(screen.queryByRole('alert')).toBeNull();
});
