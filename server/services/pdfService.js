
const { runIsolated } = require('./ingestion/isolate');
const { boundText } = require('../utils/boundText');

// Resumes and job descriptions; the same cap as services/ingestion/pdf.js.
const MAX_PAGES = 30;

const readPdfText = async (dataBuffer) => {
    const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');

    // Convert Buffer to Uint8Array
    const uint8Array = new Uint8Array(dataBuffer);

    const loadingTask = pdfjsLib.getDocument({
        data: uint8Array,
        useSystemFonts: true, // Helps with font rendering
        disableFontFace: true, // Disable font face if causing issues
        isEvalSupported: false, // The file is a stranger's: no generated code
    });

    const pdfDocument = await loadingTask.promise;
    const numPages = Math.min(pdfDocument.numPages, MAX_PAGES);
    let fullText = '';

    for (let i = 1; i <= numPages; i++) {
        const page = await pdfDocument.getPage(i);
        const textContent = await page.getTextContent();

        const pageText = textContent.items
            .map(item => item.str)
            .join(' ');

        fullText += pageText + '\n\n';
    }

    return { text: fullText.trim() };
};

const parsePDF = async (dataBuffer) => {
    try {
        const { text } = await runIsolated(__filename, 'readPdfText', [dataBuffer]);
        return { text: boundText(text) };
    } catch (error) {
        console.error("PDF Parsing Error in Service:", error);
        // Rethrow for controller to catch
        throw Object.assign(new Error(`Failed to parse PDF: ${error.message}`), { code: error.code, status: error.status });
    }
};

module.exports = { parsePDF, readPdfText };
