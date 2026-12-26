/** Shared parts of the "something was assigned / recorded for you" emails. */
const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** The address of a screen of the web app, e.g. appUrl('/type-tests'). */
const appUrl = (path) => {
    const base = clean(process.env.FRONTEND_URL).replace(/\/+$/, '');
    return `${base && !base.includes('localhost') ? base : 'https://arcrm.co.in'}${path}`;
};

/** `rows`: [label, value] pairs; labels are ours, everything else is escaped. */
const noticeHtml = ({ heading, name, intro, rows, url, button }) => `
<div style="background:#f8fafc;padding:32px 16px;font-family:Arial,sans-serif;color:#0f172a">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:28px">
    <h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(heading)}</h1>
    <p style="font-size:14px;line-height:1.6;margin:0 0 16px">Dear ${escapeHtml(name)},<br>${escapeHtml(intro)}</p>
    <table cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;border-collapse:collapse">
      ${rows.map(([label, value]) => `<tr><td style="padding:8px 12px 8px 0;color:#64748b;vertical-align:top;white-space:nowrap">${label}</td><td style="padding:8px 0;font-weight:bold">${escapeHtml(value)}</td></tr>`).join('\n      ')}
    </table>
    <p style="margin:24px 0 0"><a href="${escapeHtml(url)}" style="display:inline-block;background:#0d9488;color:#ffffff;text-decoration:none;font-size:14px;font-weight:bold;padding:12px 20px;border-radius:8px">${escapeHtml(button)}</a></p>
  </div>
</div>`;

const noticeText = ({ name, intro, rows, url, button }) => (
    `Dear ${name},\n\n${intro}\n\n${rows.map(([label, value]) => `${label}: ${value}`).join('\n')}\n\n${button}: ${url}`
);

module.exports = { clean, appUrl, noticeHtml, noticeText };
