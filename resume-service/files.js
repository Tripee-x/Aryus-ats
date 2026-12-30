const fs = require('fs/promises');
const path = require('path');
const { fork } = require('child_process');
const { IngestionError, cleanText } = require('./extraction');

async function listFiles(root, recursive) {
    const result = [];
    async function walk(directory) {
        for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
            if (entry.name.startsWith('.') || entry.name.startsWith('~$') || /\.(tmp|part|crdownload)$/i.test(entry.name)) continue;
            const full = path.join(directory, entry.name);
            if (entry.isDirectory() && recursive) await walk(full);
            else if (entry.isFile()) {
                const stat = await fs.lstat(full);
                if (!stat.isSymbolicLink()) result.push({ full, stat, fileName: path.relative(root, full) });
            }
        }
    }
    await walk(root);
    return result.sort((a, b) => a.fileName.localeCompare(b.fileName));
}

async function readStableFile(file, maxBytes, root) {
    // Resolve again immediately before opening: reject files escaping the configured inbox.
    const real = await fs.realpath(file.full);
    const relative = path.relative(root, real);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new IngestionError('UNSAFE_PATH');
    const handle = await fs.open(real, 'r');
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size !== file.stat.size || stat.mtimeMs !== file.stat.mtimeMs || stat.ino !== file.stat.ino) return null;
        if (stat.size > maxBytes) throw new IngestionError('FILE_TOO_LARGE');
        // Bounded read even if another process grows the file while it is open.
        const buffer = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
            if (!bytesRead) break;
            offset += bytesRead;
        }
        const after = await handle.stat();
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || offset !== stat.size) return null;
        return buffer.subarray(0, offset);
    } finally { await handle.close(); }
}

function extractResume(buffer, fileName) {
    const format = path.extname(fileName).slice(1).toLowerCase();
    if (!['pdf', 'doc', 'docx'].includes(format)) return Promise.reject(new IngestionError('UNSUPPORTED_FORMAT'));
    const validSignature = format === 'pdf' ? buffer.subarray(0, 1024).includes(Buffer.from('%PDF-')) :
        format === 'doc' ? buffer.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex')) :
            buffer.subarray(0, 4).equals(Buffer.from('504b0304', 'hex'));
    if (!validSignature) return Promise.reject(new IngestionError(`MALFORMED_${format.toUpperCase()}`));
    return new Promise((resolve, reject) => {
        const child = fork(path.join(__dirname, 'document-child.js'), [], {
            execArgv: ['--max-old-space-size=256'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
        });
        let settled = false;
        const finish = (error, text) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            child.kill();
            if (error) reject(error);
            else {
                try { resolve(cleanText(text)); } catch (err) { reject(err); }
            }
        };
        const timer = setTimeout(() => finish(new IngestionError(`${format.toUpperCase()}_PARSE_TIMEOUT`)), 30000);
        child.once('error', () => finish(new IngestionError(`${format.toUpperCase()}_PARSE_FAILED`)));
        child.once('exit', () => finish(new IngestionError(`${format.toUpperCase()}_PARSE_FAILED`)));
        child.once('message', message => finish(message.error ? new IngestionError(message.error) : null, message.text));
        child.send({ base64: buffer.toString('base64'), format }, error => {
            if (error) finish(new IngestionError(`${format.toUpperCase()}_PARSE_FAILED`));
        });
    });
}

module.exports = { listFiles, readStableFile, extractResume };
