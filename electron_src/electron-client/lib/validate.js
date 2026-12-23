'use strict';
// Shared validation for reports created in the Electron client.

const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB

function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function validateReport(input) {
  const r = {
    type: String(input?.type ?? '').trim(),
    description: String(input?.description ?? '').trim(),
    date: String(input?.date ?? '').trim(),
    location: String(input?.location ?? '').trim(),
    retrieval_location: String(input?.retrieval_location ?? '').trim(),
  };
  const errors = [];
  if (!['Lost', 'Found'].includes(r.type)) errors.push('Type must be Lost or Found.');
  if (!r.description) errors.push('Description is required.');
  if (r.description.length > 500) errors.push('Description must be 500 characters or fewer.');
  if (!isRealDate(r.date)) errors.push('Date must be a valid date (YYYY-MM-DD).');
  if (!r.location) errors.push('Location is required.');
  if (r.type === 'Found' && !r.retrieval_location) errors.push('Say where a Found item can be claimed.');
  return { ok: errors.length === 0, errors, clean: r };
}

// Identify JPEG/PNG by magic bytes instead of trusting the file extension.
function sniffImage(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

module.exports = { validateReport, sniffImage, isRealDate, MAX_PHOTO_BYTES };
