import React from 'react';
import './Loader.css';

const Loader = ({ text = 'Loading...' }) => {
    return (
        <div className="loader-overlay">
            <div className="loader-content">
                <div className="spinner"></div>
                <p>{text}</p>
            </div>
        </div>
    );
};

export default Loader;
