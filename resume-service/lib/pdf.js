
const parsePDF = async (dataBuffer) => {
    try {
        const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');

        // Convert Buffer to Uint8Array
        const uint8Array = new Uint8Array(dataBuffer);

        const loadingTask = pdfjsLib.getDocument({
            data: uint8Array,
            useSystemFonts: true, // Helps with font rendering
            disableFontFace: true, // Disable font face if causing issues
        });

        const pdfDocument = await loadingTask.promise;
        const numPages = pdfDocument.numPages;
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
    } catch (error) {
        console.error("PDF Parsing Error in Service:", error);
        throw new Error(`Failed to parse PDF: ${error.message}`); // Rethrow for controller to catch
    }
};

module.exports = { parsePDF };
