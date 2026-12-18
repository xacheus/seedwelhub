// Chat attachment rules — PDFs and office/business documents only.
//
// Pure and dependency-free so the same rules run in the composer, the upload
// helper and the verification suite. Anything a browser or an operating system
// might *execute* (scripts, HTML, SVG, installers) is refused by extension, and
// Cloudinary's `raw` resource type then serves the file as a download rather
// than as page code.

export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024; // 15 MB

const ACCEPTED_DOCUMENT_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'text/csv',
  'text/plain',
  'text/rtf',
  'application/rtf',
]);

const ACCEPTED_DOCUMENT_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt', 'rtf', 'odt', 'ods', 'odp',
]);

const EXECUTABLE_EXTENSIONS =
  /(?:^|\.)(?:exe|msi|bat|cmd|com|scr|pif|hta|dll|jar|apk|aab|dmg|pkg|sh|bash|ps1|vbs|wsf|js|mjs|cjs|ts|html?|xhtml|php|py|rb|pl|svg)(?:$|\.)/i;

/** @returns {'raw'} or throws a user-facing error. */
export function validateDocumentFile(file) {
  if (!file) throw new Error('Please choose a file to share.');
  if (EXECUTABLE_EXTENSIONS.test(file.name || '')) {
    throw new Error('This file type cannot be shared in chat. Send a PDF or an office document instead.');
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    throw new Error('Documents must be 15 MB or smaller.');
  }
  const type = String(file.type || '').toLowerCase();
  const extension = String(file.name || '').split('.').pop().toLowerCase();
  if (ACCEPTED_DOCUMENT_TYPES.has(type) || ACCEPTED_DOCUMENT_EXTENSIONS.has(extension)) {
    return 'raw';
  }
  throw new Error('Only PDF, Word, Excel, PowerPoint, CSV or text documents can be shared.');
}
