import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const PortalDropdown = ({ isOpen, anchorRef, children }) => {
    const [coords, setCoords] = useState({ top: 0, bottom: 0, left: 0, width: 0, showAbove: false });

    useEffect(() => {
        if (isOpen && anchorRef.current) {
            const updatePosition = () => {
                if (!anchorRef.current) return;
                const rect = anchorRef.current.getBoundingClientRect();
                const dropdownHeight = 320;
                const spaceBelow = window.innerHeight - rect.bottom;
                const spaceAbove = rect.top;
                const showAbove = spaceBelow < dropdownHeight && spaceAbove > spaceBelow;

                setCoords({
                    top: rect.top + window.scrollY,
                    bottom: rect.bottom + window.scrollY,
                    left: rect.left + window.scrollX,
                    width: rect.width,
                    showAbove
                });
            };
            
            updatePosition();
            window.addEventListener('resize', updatePosition);
            window.addEventListener('scroll', updatePosition, { capture: true, passive: true });
            
            return () => {
                window.removeEventListener('resize', updatePosition);
                window.removeEventListener('scroll', updatePosition, { capture: true, passive: true });
            };
        }
    }, [isOpen, anchorRef]);

    if (!isOpen || !anchorRef.current) return null;

    const topPosition = coords.showAbove ? coords.top - 4 : coords.bottom + 4;
    const transform = coords.showAbove ? 'translateY(-100%)' : 'none';

    // Kept inside the screen: narrower, and moved left, on a phone.
    const width = Math.min(Math.max(coords.width, 360), window.innerWidth - 16);
    const left = Math.max(8, Math.min(coords.left, window.scrollX + window.innerWidth - width - 8));

    return createPortal(
        <div 
            style={{ 
                position: 'absolute', 
                top: `${topPosition}px`, 
                left: `${left}px`, 
                width: `${width}px`,
                transform: transform,
                zIndex: 9999 
            }}
            onClick={(e) => e.stopPropagation()}
        >
            {children}
        </div>,
        document.body
    );
};

export default PortalDropdown;

