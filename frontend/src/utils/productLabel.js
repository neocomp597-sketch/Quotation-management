/**
 * A product as Serial No Transfer shows it: its Product Master description, else its name (client,
 * 2026-12-29: the ticket form showed another text than the list the ticket was raised from).
 */
export const productText = (product) => String(product?.description || '').trim()
    || String(product?.productName || '').trim() || String(product?.productCode || '').trim();

/** "Description (CODE)", for product dropdowns. */
export const productLabel = (product) => {
    const text = productText(product);
    const code = String(product?.productCode || '').trim();
    return code && code !== text ? `${text} (${code})` : text;
};

/** The product of `products` with this code, else (a serial without a code) the one with this name. */
export const findProductOf = (products, code, name) => {
    const key = (value) => String(value || '').trim().toLowerCase();
    if (key(code)) return products.find((product) => key(product.productCode) === key(code));
    return key(name) ? products.find((product) => key(product.productName) === key(name)) : undefined;
};

/** `list` with the entries of `kept` it does not have, in front; `kept` ones chosen on an open form. */
export const mergeById = (list, kept = []) => {
    const ids = new Set(list.map((item) => String(item._id)));
    return [...kept.filter((item) => !ids.has(String(item._id))), ...list];
};
