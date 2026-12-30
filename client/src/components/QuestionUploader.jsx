import React, { useState } from 'react';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../utils/uploadLimits';
import { xlsxBufferToGrid, csvTextToGrid } from '../utils/spreadsheetGrid';

const QuestionUploader = ({ onQuestionsChange, initialQuestions = [] }) => {
    const [questions, setQuestions] = useState(initialQuestions);
    const [manualInput, setManualInput] = useState('');
    const [activeTab, setActiveTab] = useState('upload'); // 'upload' | 'manual' | 'preview'
    const [fileName, setFileName] = useState('');

    const handleFileUpload = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const tooLarge = fileTooLargeMessage(file);
        if (tooLarge) {
            e.target.value = '';
            setFileName('');
            alert(tooLarge);
            return;
        }

        setFileName(file.name);
        const ext = file.name.split('.').pop().toLowerCase();

        const applyGrid = (data) => {
            // Assume questions are in the first column, skipping header if likely
            // Or just take all non-empty strings from first column
            const extracted = data
                .flat()
                .filter(cell => typeof cell === 'string' && cell.trim().length > 5); // Basic filter

            setQuestions(extracted);
            onQuestionsChange(extracted);
            setActiveTab('preview');
        };

        if (ext === 'csv') {
            const reader = new FileReader();
            reader.onload = (evt) => applyGrid(csvTextToGrid(evt.target.result));
            reader.readAsText(file);
            return;
        }

        if (ext !== 'xlsx') {
            alert('Only .xlsx or .csv files are supported. Legacy .xls files must be re-saved as .xlsx first.');
            return;
        }

        const reader = new FileReader();
        reader.onload = async (evt) => {
            try {
                applyGrid(await xlsxBufferToGrid(evt.target.result));
            } catch {
                alert('Could not read file. Make sure it is a valid .xlsx.');
            }
        };
        reader.readAsArrayBuffer(file);
    };

    const handleManualSubmit = () => {
        const lines = manualInput.split('\n').filter(line => line.trim().length > 0);
        const newQuestions = [...questions, ...lines];
        setQuestions(newQuestions);
        onQuestionsChange(newQuestions);
        setManualInput('');
        setActiveTab('preview');
    };

    const removeQuestion = (index) => {
        const updated = questions.filter((_, i) => i !== index);
        setQuestions(updated);
        onQuestionsChange(updated);
    };

    return (
        <div className="question-uploader">
            <div className="uploader-tabs">
                <button
                    type="button"
                    className={`tab-btn ${activeTab === 'upload' ? 'active' : ''}`}
                    onClick={() => setActiveTab('upload')}
                >
                    Upload Excel
                </button>
                <button
                    type="button"
                    className={`tab-btn ${activeTab === 'manual' ? 'active' : ''}`}
                    onClick={() => setActiveTab('manual')}
                >
                    Manual Entry
                </button>
                <button
                    type="button"
                    className={`tab-btn ${activeTab === 'preview' ? 'active' : ''}`}
                    onClick={() => setActiveTab('preview')}
                >
                    Preview ({questions.length})
                </button>
            </div>

            <div className="uploader-content">
                {activeTab === 'upload' && (
                    <div className="upload-area">
                        <input
                            type="file"
                            aria-label="Question file"
                            accept=".xlsx, .csv"
                            onChange={handleFileUpload}
                            className="file-input"
                        />
                        <p className="help-text">
                            Upload an Excel (.xlsx) or CSV file, up to {MAX_UPLOAD_LABEL}. The first column should contain the questions.
                        </p>
                        {fileName && <p className="file-name">Selected: {fileName}</p>}
                    </div>
                )}

                {activeTab === 'manual' && (
                    <div className="manual-area">
                        <textarea
                            className="textarea"
                            aria-label="Questions, one per line"
                            rows="5"
                            placeholder="Type questions here, one per line..."
                            value={manualInput}
                            onChange={(e) => setManualInput(e.target.value)}
                        />
                        <button type="button" className="secondary-btn small" onClick={handleManualSubmit}>
                            Add Questions
                        </button>
                    </div>
                )}

                {activeTab === 'preview' && (
                    <div className="preview-area">
                        {questions.length === 0 ? (
                            <p className="empty-state">No questions added yet.</p>
                        ) : (
                            <ul className="question-list">
                                {questions.map((q, i) => (
                                    <li key={i} className="question-item">
                                        <span className="q-text">{i + 1}. {q}</span>
                                        <button
                                            type="button"
                                            className="remove-btn"
                                            aria-label={`Remove question ${i + 1}`}
                                            onClick={() => removeQuestion(i)}
                                        >
                                            &times;
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                )}
            </div>

            <style>{`
                .question-uploader {
                    border: 1px solid var(--border);
                    border-radius: 8px;
                    overflow: hidden;
                    margin-top: 0.5rem;
                }
                .uploader-tabs {
                    display: flex;
                    border-bottom: 1px solid var(--border);
                    background: var(--surface-alt);
                }
                .tab-btn {
                    flex: 1;
                    padding: 0.5rem;
                    background: none;
                    border: none;
                    cursor: pointer;
                    font-size: 0.9rem;
                    color: var(--muted);
                    transition: all 0.2s;
                }
                .tab-btn.active {
                    background: var(--surface);
                    color: var(--text);
                    font-weight: 600;
                    border-bottom: 2px solid var(--accent);
                }
                .uploader-content {
                    padding: 1rem;
                    background: var(--surface);
                }
                .question-list {
                    list-style: none;
                    padding: 0;
                    margin: 0;
                    max-height: 200px;
                    overflow-y: auto;
                }
                .question-item {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    padding: 0.5rem;
                    border-bottom: 1px solid var(--border);
                    font-size: 0.9rem;
                }
                .remove-btn {
                    background: none;
                    border: none;
                    color: #ff4d4f;
                    cursor: pointer;
                    font-size: 1.2rem;
                }
                .textarea {
                    width: 100%;
                    margin-bottom: 0.5rem;
                }
                .secondary-btn.small {
                    padding: 0.3rem 0.8rem;
                    font-size: 0.85rem;
                }
            `}</style>
        </div>
    );
};

export default QuestionUploader;
