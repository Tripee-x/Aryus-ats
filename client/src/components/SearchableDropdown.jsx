import { useState, useEffect, useRef } from 'react';

/**
 * SearchableDropdown Component
 * 
 * @param {Array} options - List of strings to select from
 * @param {string|Array} value - Current value (string for single, array for multi)
 * @param {function} onChange - Callback (receives string or array)
 * @param {string} placeholder - Input placeholder
 * @param {boolean} multiSelect - If true, enables tag-based multi-selection
 */
function SearchableDropdown({ options, value, onChange, placeholder, multiSelect = false, disabled = false }) {
    const [isOpen, setIsOpen] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const [shownValue, setShownValue] = useState('');
    const wrapperRef = useRef(null);

    useEffect(() => {
        function handleClickOutside(event) {
            if (wrapperRef.current && !wrapperRef.current.contains(event.target)) {
                setIsOpen(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, [wrapperRef]);

    if (disabled && isOpen) setIsOpen(false);

    // A single select shows its value in the input, also when the parent changes it.
    if (!multiSelect && value !== shownValue) {
        setShownValue(value);
        if (value) setSearchTerm(value);
    }

    const filteredOptions = options.filter(option =>
        option.toLowerCase().includes(searchTerm.toLowerCase())
    );

    const handleSelect = (option) => {
        if (multiSelect) {
            if (!value.includes(option)) {
                onChange([...value, option]);
            }
            setSearchTerm(''); // Clear search after adding
        } else {
            onChange(option);
            setSearchTerm(option); // Show selected value in input (optional behavior)
            setIsOpen(false);
        }
    };

    const handleRemoveTag = (tagToRemove) => {
        onChange(value.filter(tag => tag !== tagToRemove));
    };

    return (
        <div
            className={`searchable-dropdown${isOpen ? ' open' : ''}${disabled ? ' disabled' : ''}`}
            ref={wrapperRef}
        >
            {multiSelect && (
                <div className={`searchable-tags${value.length > 0 ? ' has-tags' : ''}`}>
                    {value.map((tag, index) => (
                        <span key={index} className="searchable-tag">
                            {tag}
                            <button
                                type="button"
                                onClick={() => handleRemoveTag(tag)}
                                className="searchable-tag-remove"
                            >
                                &times;
                            </button>
                        </span>
                    ))}
                </div>
            )}

            <input
                type="text"
                className="input searchable-dropdown-input"
                value={searchTerm}
                onChange={(e) => {
                    if (disabled) return;
                    setSearchTerm(e.target.value);
                    if (!isOpen) setIsOpen(true);
                    // If single select, we might want to clear the value if user clears input
                    if (!multiSelect && e.target.value === '') {
                        onChange('');
                    }
                }}
                onFocus={() => !disabled && setIsOpen(true)}
                placeholder={placeholder}
                disabled={disabled}
            />
            <span className="searchable-dropdown-icon" aria-hidden="true" />

            {isOpen && filteredOptions.length > 0 && (
                <ul className="searchable-dropdown-list">
                    {filteredOptions.slice(0, 50).map((option, index) => (
                        <li
                            key={index}
                            onClick={() => handleSelect(option)}
                            className="searchable-dropdown-item"
                        >
                            {option}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

export default SearchableDropdown;
