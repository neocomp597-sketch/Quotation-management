/**
 * Format a number in Indian currency format (lakhs)
 * @param {number} value - The value to format
 * @param {number} decimals - Number of decimal places (default: 2)
 * @returns {string} Formatted value like "12.34 L" or "1,234.56 L"
 */
export const formatToLakhs = (value, decimals = 2) => {
    if (value === null || value === undefined || isNaN(value) || Number(value) === 0) return '-';
    
    const numValue = Number(value);
    const lakhValue = numValue / 100000; // 1 Lakh = 100,000
    
    const formatted = lakhValue.toLocaleString('en-IN', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    });
    
    if (Number(formatted) === 0) return '-';
    
    return `${formatted} L`;
};

/**
 * Format a number with Indian locale (comma separated)
 * @param {number} value - The value to format
 * @param {number} decimals - Number of decimal places
 * @returns {string} Formatted value
 */
export const formatToIndian = (value, decimals = 2) => {
    if (!value || isNaN(value) || Number(value) === 0) return '-';
    
    return Number(value).toLocaleString('en-IN', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    });
};

/**
 * Format percentage value
 * @param {number} value - The percentage value
 * @param {number} decimals - Number of decimal places
 * @returns {string} Formatted percentage like "12.34%"
 */
export const formatPercentage = (value, decimals = 1) => {
    if (!value || isNaN(value) || Number(value) === 0) return '-';
    
    return `${Number(value).toLocaleString('en-IN', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    })}%`;
};

/**
 * Format currency value
 * @param {number} value - The currency value in rupees
 * @param {number} decimals - Number of decimal places
 * @returns {string} Formatted value
 */
export const formatCurrency = (value, decimals = 2) => {
    if (!value || isNaN(value) || Number(value) === 0) return '-';
    
    return `₹ ${Number(value).toLocaleString('en-IN', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    })}`;
};

/** An amount in full, e.g. ₹12,34,567. A missing amount is a dash, not ₹0. */
export const formatMoney = (value) => (
    value === null || value === undefined || Number.isNaN(Number(value))
        ? '-'
        : `₹${Math.round(Number(value)).toLocaleString('en-IN')}`
);

/** A short amount for a chart axis: ₹50K, ₹2.5L, ₹1Cr. */
export const formatMoneyShort = (value) => {
    const amount = Number(value) || 0;
    const short = (unit, name) => `₹${Number((amount / unit).toFixed(2))}${name}`;
    if (Math.abs(amount) >= 10000000) return short(10000000, 'Cr');
    if (Math.abs(amount) >= 100000) return short(100000, 'L');
    if (Math.abs(amount) >= 1000) return short(1000, 'K');
    return `₹${amount}`;
};

/** A percentage, or a dash when there is nothing to work it out from. */
export const formatPercent = (value) => (value === null || value === undefined ? '-' : `${value}%`);
