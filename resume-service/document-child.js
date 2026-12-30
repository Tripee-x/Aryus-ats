const { parsePDF } = require('./lib/pdf');
process.once('message', async message => {
    try {
        const buffer = Buffer.from(message.base64, 'base64');
        let text;
        if (message.format === 'pdf') {
            text = (await parsePDF(buffer)).text;
        } else {
            const WordExtractor = require('word-extractor');
            const document = await new WordExtractor().extract(buffer);
            // Contacts often appear in headers or floating text boxes in Word resumes.
            // Exclude comments/annotations: they are reviewer notes, not resume evidence.
            text = [document.getHeaders({ includeFooters: false }), document.getBody(),
                document.getTextboxes(), document.getFooters(), document.getFootnotes(), document.getEndnotes()]
                .filter(Boolean).join('\n\n');
        }
        process.send({ text }, () => process.exit(0));
    } catch {
        process.send({ error: `MALFORMED_${message.format.toUpperCase()}` }, () => process.exit(1));
    }
});
