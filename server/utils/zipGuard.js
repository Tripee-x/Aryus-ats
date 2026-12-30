'use strict';
/**
 * Refuses a zip container (docx, xlsx) whose contents unpack to more than
 * `maxBytes`. The sizes written in the zip are the uploader's claim, so every entry
 * is actually inflated, with the remaining allowance as its limit.
 * Synchronous: call it inside a worker (services/ingestion/isolate.js).
 */
const zlib = require('zlib');

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const MAX_UNPACKED_BYTES = 40 * 1024 * 1024;
const MAX_ENTRIES = 2000;

const refuse = (message) => { throw Object.assign(new Error(message), { code: 'DOCUMENT_TOO_COMPLEX', status: 422 }); };

function assertZipFits(buffer, maxBytes = MAX_UNPACKED_BYTES) {
    let end = buffer.length - 22;
    const lowest = Math.max(0, end - 0xffff);
    while (end >= lowest && buffer.readUInt32LE(end) !== END_OF_DIRECTORY) end -= 1;
    if (end < lowest) refuse('This file is damaged and could not be read.');

    const count = buffer.readUInt16LE(end + 10);
    if (count > MAX_ENTRIES) refuse('This file has too many parts to read.');
    let at = buffer.readUInt32LE(end + 16);
    let left = maxBytes;
    try {
        for (let i = 0; i < count; i += 1) {
            if (buffer.readUInt32LE(at) !== DIRECTORY_ENTRY) refuse('This file is damaged and could not be read.');
            const method = buffer.readUInt16LE(at + 10);
            const packed = buffer.readUInt32LE(at + 20);
            const local = buffer.readUInt32LE(at + 42);
            const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
            const data = buffer.subarray(start, start + packed);
            left -= method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, left) }).length : data.length;
            if (left < 0) refuse('This file unpacks to more data than can be read.');
            at += 46 + buffer.readUInt16LE(at + 28) + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
        }
    } catch (err) {
        if (err.code === 'ERR_BUFFER_TOO_LARGE') refuse('This file unpacks to more data than can be read.');
        if (err.code === 'DOCUMENT_TOO_COMPLEX') throw err;
        refuse('This file is damaged and could not be read.');
    }
}

module.exports = { assertZipFits, MAX_UNPACKED_BYTES };
