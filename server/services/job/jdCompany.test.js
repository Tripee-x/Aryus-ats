'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { companyInDescription } = require('./jdCompany');

const COMPANIES = [{ id: 'c1', name: 'Sample Payments' }, { id: 'c2', name: 'Example Labs Pvt. Ltd.' }, { id: 'c3', name: 'Go' }];
const find = (text) => { const { companyName, companyId } = companyInDescription(text, COMPANIES); return [companyName, companyId]; };

test('a company the description states is returned, with the id of the same name', () => {
    assert.deepEqual(find('Company: Sample Payments\nWe need an engineer.'), ['Sample Payments', 'c1']);
    assert.deepEqual(find('Backend Engineer\nCompany Name - x\nEmployer: SAMPLE  PAYMENTS.'), ['SAMPLE  PAYMENTS', 'c1']);
    assert.deepEqual(find('Backend Engineer\n\nAbout Example Labs Pvt Ltd\nWe build tools.'), ['Example Labs Pvt Ltd', 'c2']);
    assert.deepEqual(find('Northwind Retail is looking for a data analyst.'), ['Northwind Retail', null]);
    assert.deepEqual(find('Great news. Northwind Retail is currently hiring in Pune.'), ['Northwind Retail', null]);
    assert.deepEqual(find('Join Northwind Retail as a designer.'), ['Northwind Retail', null]);
});

test('one of the user\'s companies named in the text is found without an introduction', () => {
    assert.deepEqual(find('At Sample Payments we care about tests.'), ['Sample Payments', 'c1']);
    assert.deepEqual(find('You will write Go services.'), [null, null], 'a short name is too likely to be something else');
    assert.deepEqual(find('Sample Payments and Example Labs Pvt. Ltd. both need this role.'), [null, null], 'two companies are not an answer');
});

test('nothing is guessed', () => {
    for (const text of ['', 'About the role\nWe build payments.', 'About Us\nWe ship.', 'Our client is hiring an engineer.', 'We are looking for a backend engineer.', 'Company: Confidential', 'About You\nYou like sample payments.']) {
        assert.deepEqual(find(text), [null, null], text);
    }
});

test('a long text is read quickly', () => {
    const t0 = Date.now();
    find(`${'Aaaa '.repeat(40000)}\n${'Company '.repeat(20000)}`);
    assert.ok(Date.now() - t0 < 1000);
});
