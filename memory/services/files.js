// The exact PDFs that were sent with an application, kept with the job. A new
// upload never replaces an older one, and Claude can read the text of each.
const crypto = require('crypto');
const { Opportunity, StoredFile } = require('../models');
const log = require('../log');
const { slugify } = require('./ids');
const { MemoryError, isDuplicate } = require('./errors');

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_TEXT = 60000;
const KINDS = { resume: 'resume.fileId', cover_letter: 'coverLetterFileId' }; // where the job points to it

async function readPdf(bytes) {
  const { extractText, getDocumentProxy } = require('unpdf'); // only loaded when a file comes in
  try {
    const { totalPages, text } = await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: false });
    return { pages: totalPages, text: text.join('\n\n').trim().slice(0, MAX_TEXT) };
  } catch { throw new MemoryError('This PDF can\'t be opened. It may be damaged or locked with a password.'); }
}

async function saveFile({ opportunityId, kind, name, data }) {
  if (!Object.hasOwn(KINDS, kind)) throw new MemoryError(`kind must be one of: ${Object.keys(KINDS).join(', ')}.`);
  if (!Buffer.isBuffer(data) || !data.length) throw new MemoryError('The file is empty.');
  if (data.length > MAX_BYTES) throw new MemoryError('The file is larger than 5 MB.');
  if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new MemoryError('Only PDF files can be saved. In Word or Google Docs, save it as a PDF first.');
  const job = await Opportunity.findById(opportunityId);
  if (!job) throw new MemoryError(`No opportunity "${opportunityId}".`);

  const { pages, text } = await readPdf(data);
  const hash = crypto.createHash('sha256').update(data).digest('hex').slice(0, 10);
  const _id = `${job.id.slice(0, 70)}-${slugify(kind)}-${hash}`.replace(/-+/g, '-'); // the same file for the same job is kept once
  const fileName = String(name || '').replace(/[\\/\r\n"]+/g, ' ').trim().slice(0, 150) || `${kind}.pdf`;
  try {
    await StoredFile.create({ _id, opportunityId: job.id, kind, name: fileName, bytes: data.length, pages, text, data });
  } catch (err) { if (!isDuplicate(err)) throw err; }
  job.set(KINDS[kind], _id);
  if (kind === 'resume' && !job.resume?.version) job.set('resume.version', fileName.replace(/\.pdf$/i, '').slice(0, 120));
  await job.save();
  log.ok('file saved', { id: _id, kind, pages, kb: Math.round(data.length / 1024) });
  if (!text) log.warn('the PDF has no readable text', { id: _id });
  return { saved: true, fileId: _id, pages, readable: Boolean(text) };
}

async function getFile({ fileId, withData = false }) {
  const file = await StoredFile.findById(String(fileId || '')).select(withData ? '-text' : '-data').lean();
  if (!file) throw new MemoryError(`No file "${fileId}".`);
  if (withData) file.data = Buffer.from(file.data.value());
  return file;
}

// For an assistant: the words of the file, not the file itself.
async function readSentFile({ fileId }) {
  const { name, kind, opportunityId, pages, text, createdAt } = await getFile({ fileId });
  log.ok('file read', { id: fileId });
  return { fileId, name, kind, opportunityId, pages, savedAt: createdAt, text: text || '', ...(!text && { note: 'This PDF is a picture, so it has no text to read. Ask Dennis for another copy.' }) };
}

module.exports = { saveFile, getFile, readSentFile, MAX_BYTES };
