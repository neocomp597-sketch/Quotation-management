/**
 * Searching several email IDs at once (client, 2026-12-26). The server reads the list
 * (backend/utils/assetSearch.js searchedEmails); a search box takes one line only, so emails pasted
 * from an Excel column, one per line, would run together: they are joined with commas instead.
 */
export const pasteEmailList = (setValue) => (event) => {
    const pasted = event.clipboardData?.getData('text') || '';
    const lines = pasted.split(/[\r\n\t]+/).map((line) => line.trim()).filter(Boolean);
    if (lines.length < 2 || !lines.every((line) => line.includes('@'))) return;
    event.preventDefault();
    const { value, selectionStart, selectionEnd } = event.target;
    const before = value.slice(0, selectionStart).trim();
    const after = value.slice(selectionEnd).trim();
    setValue([before.replace(/[,;]$/, ''), ...lines, after.replace(/^[,;]/, '')].filter(Boolean).join(', '));
};
