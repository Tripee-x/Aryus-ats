import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown, Search, X, Check } from 'lucide-react';

export default function MultiSelectDropdown({
    label = 'Skills',
    options = [],
    selectedValues = [],
    onChange,
    placeholder = 'All skills',
    searchPlaceholder = 'Search skills...'
}) {
    const [isOpen, setIsOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const dropdownRef = useRef(null);

    // Close on outside click
    useEffect(() => {
        function handleClickOutside(event) {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
                setIsOpen(false);
            }
        }
        function handleKeyDown(event) {
            if (event.key === 'Escape') {
                setIsOpen(false);
            }
        }
        if (isOpen) {
            document.addEventListener('mousedown', handleClickOutside);
            document.addEventListener('keydown', handleKeyDown);
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen]);

    const handleToggle = (value) => {
        const next = selectedValues.includes(value)
            ? selectedValues.filter(v => v !== value)
            : [...selectedValues, value];
        onChange(next);
    };

    const handleClearAll = (e) => {
        e.stopPropagation();
        onChange([]);
    };

    const filteredOptions = options.filter(opt => {
        if (!searchQuery.trim()) return true;
        return (opt.value || '').toLowerCase().includes(searchQuery.toLowerCase().trim());
    });

    const selectedCount = selectedValues.length;

    return (
        <div className={`tp-multiselect-container ${isOpen ? 'open' : ''}`} ref={dropdownRef}>
            <span className="tp-filter-title">{label}</span>
            <button
                type="button"
                className={`tp-multiselect-trigger ${selectedCount > 0 ? 'has-selection' : ''}`}
                onClick={() => setIsOpen(prev => !prev)}
                aria-haspopup="listbox"
                aria-expanded={isOpen}
            >
                <span className="tp-multiselect-text">
                    {selectedCount === 0 ? (
                        placeholder
                    ) : selectedCount === 1 ? (
                        selectedValues[0]
                    ) : (
                        `${selectedCount} selected`
                    )}
                </span>
                <div className="tp-multiselect-icons">
                    {selectedCount > 0 && (
                        <span
                            role="button"
                            className="tp-multiselect-clear"
                            onClick={handleClearAll}
                            title="Clear all"
                        >
                            <X size={12} />
                        </span>
                    )}
                    <ChevronDown size={14} className={`tp-chevron ${isOpen ? 'rotated' : ''}`} />
                </div>
            </button>

            {isOpen && (
                <div className="tp-multiselect-dropdown" role="listbox" aria-multiselectable="true">
                    <div className="tp-multiselect-search-box">
                        <Search size={14} className="tp-search-icon" />
                        <input
                            type="text"
                            placeholder={searchPlaceholder}
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            autoFocus
                            onClick={e => e.stopPropagation()}
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                className="tp-search-clear-btn"
                                onClick={() => setSearchQuery('')}
                            >
                                <X size={12} />
                            </button>
                        )}
                    </div>

                    <div className="tp-multiselect-actions">
                        <span className="tp-multiselect-count">
                            {selectedCount > 0
                                ? `${selectedCount} selected`
                                : `${options.length} skills available`}
                        </span>
                        {selectedCount > 0 && (
                            <button
                                type="button"
                                className="tp-multiselect-reset-btn"
                                onClick={handleClearAll}
                            >
                                Clear all
                            </button>
                        )}
                    </div>

                    <div className="tp-multiselect-options">
                        {filteredOptions.length === 0 ? (
                            <div className="tp-multiselect-empty">No matching skills found</div>
                        ) : (
                            filteredOptions.map(opt => {
                                const isSelected = selectedValues.includes(opt.value);
                                return (
                                    <div
                                        key={opt.value}
                                        className={`tp-multiselect-option ${isSelected ? 'selected' : ''}`}
                                        onClick={() => handleToggle(opt.value)}
                                        role="option"
                                        aria-selected={isSelected}
                                    >
                                        <div className={`tp-checkbox ${isSelected ? 'checked' : ''}`}>
                                            {isSelected && <Check size={12} strokeWidth={3} />}
                                        </div>
                                        <span className="tp-option-label">{opt.value}</span>
                                        {opt.count != null && (
                                            <span className="tp-option-count">({opt.count})</span>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
