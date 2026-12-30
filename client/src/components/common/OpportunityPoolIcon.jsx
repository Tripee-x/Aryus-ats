import React from 'react';

/**
 * OpportunityPoolIcon
 * Custom redefined icon representing the Opportunity Pool:
 * A central talent hub containing a collaborative team cluster connected
 * to 8 distributed opportunity / market nodes.
 * Designed to seamlessly match Lucide icon geometry and stroke weights.
 */
export function OpportunityPoolIcon({
    size = 20,
    className = '',
    strokeWidth = 2.2,
    color = 'currentColor',
    ...props
}) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={size}
            height={size}
            viewBox="0 0 64 64"
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`shrink-0 ${className}`}
            {...props}
        >
            {/* Outer radiating spokes */}
            <line x1="32" y1="15" x2="32" y2="8" />
            <line x1="32" y1="49" x2="32" y2="56" />
            <line x1="15" y1="32" x2="8" y2="32" />
            <line x1="49" y1="32" x2="56" y2="32" />
            <line x1="20" y1="20" x2="15.2" y2="15.2" />
            <line x1="44" y1="20" x2="48.8" y2="15.2" />
            <line x1="20" y1="44" x2="15.2" y2="48.8" />
            <line x1="44" y1="44" x2="48.8" y2="48.8" />

            {/* Outer 8 satellite nodes */}
            <circle cx="32" cy="5" r="3" />
            <circle cx="32" cy="59" r="3" />
            <circle cx="5" cy="32" r="3" />
            <circle cx="59" cy="32" r="3" />
            <circle cx="12.9" cy="12.9" r="3" />
            <circle cx="51.1" cy="12.9" r="3" />
            <circle cx="12.9" cy="51.1" r="3" />
            <circle cx="51.1" cy="51.1" r="3" />

            {/* Central hub boundary circle */}
            <circle cx="32" cy="32" r="17" />

            {/* Internal talent / opportunity people cluster */}
            {/* Top Person */}
            <circle cx="32" cy="21.5" r="2.4" />
            <path d="M 27 29.5 C 27 26.2 29 25.2 32 25.2 C 35 25.2 37 26.2 37 29.5 Z" />

            {/* Middle tier connector bar */}
            <line x1="27.5" y1="38.5" x2="36.5" y2="38.5" />

            {/* Left Person */}
            <circle cx="23.5" cy="30" r="2.3" />
            <path d="M 18.5 38.5 C 18.5 35.2 20.6 34 23.5 34 C 26.4 34 28.5 35.2 28.5 38.5 Z" />

            {/* Right Person */}
            <circle cx="40.5" cy="30" r="2.3" />
            <path d="M 35.5 38.5 C 35.5 35.2 37.6 34 40.5 34 C 43.4 34 45.5 35.2 45.5 38.5 Z" />

            {/* Front / Center Person */}
            <circle cx="32" cy="34" r="2.4" />
            <path d="M 25 44 C 25 39.8 28 38.5 32 38.5 C 36 38.5 39 39.8 39 44 Z" />
        </svg>
    );
}

export default OpportunityPoolIcon;
