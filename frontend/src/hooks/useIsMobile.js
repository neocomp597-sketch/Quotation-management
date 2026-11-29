import { useEffect, useState } from 'react';

// Phone width: below Tailwind's md breakpoint (768px), as the layout's own md: classes use.
const PHONE_QUERY = '(max-width: 767px)';

const matchesPhone = () => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches;

/** True while the screen is phone width; follows rotation and window resizing. */
const useIsMobile = () => {
    const [isMobile, setIsMobile] = useState(matchesPhone);

    useEffect(() => {
        const query = window.matchMedia(PHONE_QUERY);
        const onChange = (event) => setIsMobile(event.matches);
        query.addEventListener('change', onChange);
        return () => query.removeEventListener('change', onChange);
    }, []);

    return isMobile;
};

export default useIsMobile;
