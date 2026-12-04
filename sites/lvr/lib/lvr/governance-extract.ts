import {
  GOVERNANCE_EXTRACTION_VERSION, GOVERNANCE_LIMITS, GovernanceError, governanceSha256,
  type ExtractedDocument, type GovernanceChunk, type GovernanceLine,
} from './governance-types';

export interface GovernanceUpload {
  id: string;
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

function mediaType(filename: string, declared: string): ExtractedDocument['mediaType'] {
  const extension = filename.toLowerCase().split('.').pop();
  const expected = extension === 'pdf' ? 'application/pdf'
    : extension === 'txt' ? 'text/plain'
      : extension === 'md' || extension === 'markdown' ? 'text/markdown' : null;
  const mime = declared.toLowerCase().split(';')[0].trim();
  // Browsers obtain File.type from the operating system, which uses several
  // Markdown aliases. The extension still chooses the parser; UTF-8 and content
  // validation below remain mandatory for every accepted text MIME type.
  const markdownAliases = ['text/plain', 'text/x-markdown', 'text/md', 'text/x-md', 'application/markdown', 'application/x-markdown'];
  if (!expected || (mime && !['application/octet-stream', expected, ...(expected === 'text/markdown' ? markdownAliases : [])].includes(mime))) {
    throw new GovernanceError('document_type_unsupported', 'Upload a text-based PDF, UTF-8 TXT, or Markdown document.');
  }
  return expected;
}

function checkUsableText(text: string, page: number | null): void {
  const label = page ? `PDF page ${page}` : 'The document';
  if (text.replace(/\s/g, '').length < 16 || !/[A-Za-z\u00c0-\uffef]/.test(text)) {
    throw new GovernanceError('document_text_unreadable', `${label} has no usable text. Upload a complete text-based document; scanned or blank pages cannot be processed.`);
  }
  if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(text) || text.includes('\ufffd')) {
    throw new GovernanceError('document_text_incomplete', `${label} contains unreadable characters. Upload a complete text export before generating rules.`);
  }
}

function canonicalLines(pages: string[], pdf: boolean): GovernanceLine[] {
  const lines: GovernanceLine[] = [];
  let characters = 0;
  for (let page = 0; page < pages.length; page++) {
    const content = pages[page].replace(/\r\n?/g, '\n').replace(/\f/g, '\n').normalize('NFC');
    checkUsableText(content, pdf ? page + 1 : null);
    for (const raw of content.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      // These are canonical extracted lines, not asserted original visual line numbers.
      for (let offset = 0; offset < line.length; offset += GOVERNANCE_LIMITS.lineCharacters) {
        const text = line.slice(offset, offset + GOVERNANCE_LIMITS.lineCharacters);
        characters += text.length + (lines.length ? 1 : 0);
        if (characters > GOVERNANCE_LIMITS.characters || lines.length >= GOVERNANCE_LIMITS.lines) {
          throw new GovernanceError('document_text_too_large', 'The extracted document exceeds the 200,000-character limit. Split it into separate approved documents.');
        }
        lines.push({ number: lines.length + 1, page: pdf ? page + 1 : null, text });
      }
    }
  }
  return lines;
}

async function pdfText(bytes: Uint8Array): Promise<string[]> {
  if (new TextDecoder().decode(bytes.subarray(0, 8)).slice(0, 5) !== '%PDF-'
    || !new TextDecoder().decode(bytes.subarray(Math.max(0, bytes.length - 1_024))).includes('%%EOF')) {
    throw new GovernanceError('document_pdf_incomplete', 'This PDF is incomplete or invalid. Upload the original complete PDF.');
  }
  const { getDocumentProxy } = await import('unpdf');
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    pdf = await getDocumentProxy(Uint8Array.from(bytes), {
      stopAtErrors: true,
      useSystemFonts: true,
      disableFontFace: true,
      useWorkerFetch: false,
      useWasm: false,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
      maxImageSize: 0,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
    });
    if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1 || pdf.numPages > GOVERNANCE_LIMITS.pages) {
      throw new GovernanceError('document_pages_exceeded', 'Upload a complete document with no more than 80 pages.');
    }
    const metadata = await pdf.getMetadata();
    const info = metadata.info as Record<string, unknown>;
    if (info.EncryptFilterName) throw new GovernanceError('document_pdf_encrypted', 'Encrypted PDFs are not supported. Upload an unencrypted copy.');
    if (info.IsXFAPresent || info.IsAcroFormPresent) {
      throw new GovernanceError('document_pdf_dynamic_content', 'This PDF contains form fields or dynamic content. Upload a flattened text-based copy so all terms can be indexed.');
    }
    const pages: string[] = [];
    let characters = 0;
    const deadline = Date.now() + 25_000;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const reader = page.streamTextContent({ includeMarkedContent: false }).getReader();
      let content = '';
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          if (Date.now() > deadline) throw new GovernanceError('document_extraction_timeout', 'The PDF could not be extracted within the processing limit. Upload a smaller text-based document.');
          const items = (next.value as { items?: Array<{ str?: unknown; hasEOL?: boolean }> }).items;
          if (!Array.isArray(items)) throw new GovernanceError('document_pdf_incomplete', `PDF page ${number} could not be read completely.`);
          for (const item of items) {
            if (typeof item.str !== 'string') continue;
            const value = item.str + (item.hasEOL ? '\n' : '');
            characters += value.length;
            if (characters > GOVERNANCE_LIMITS.characters) throw new GovernanceError('document_text_too_large', 'The extracted PDF exceeds the 200,000-character limit.');
            content += value;
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        page.cleanup();
      }
      checkUsableText(content, number);
      pages.push(content);
    }
    return pages;
  } catch (error) {
    if (error instanceof GovernanceError) throw error;
    const name = error instanceof Error ? error.name : '';
    if (name === 'PasswordException') throw new GovernanceError('document_pdf_encrypted', 'Encrypted or password-protected PDFs are not supported. Upload an unencrypted copy.');
    throw new GovernanceError('document_pdf_incomplete', 'The complete PDF text could not be extracted. Upload a valid, unencrypted text-based PDF.');
  } finally {
    await pdf?.loadingTask.destroy().catch(() => undefined);
  }
}

export async function extractGovernanceDocument(input: GovernanceUpload): Promise<ExtractedDocument> {
  if (!/^[A-Za-z0-9_.:-]{1,180}$/.test(input.id)) throw new GovernanceError('document_id_invalid', 'The document identifier is invalid.');
  if (!input.filename || input.filename.length > 250 || /[\u0000-\u001f]/.test(input.filename)) throw new GovernanceError('document_filename_invalid', 'Choose a valid document filename.');
  if (!(input.bytes instanceof Uint8Array) || !input.bytes.length || input.bytes.length > GOVERNANCE_LIMITS.bytes) {
    throw new GovernanceError('document_size_exceeded', 'Upload a nonempty document no larger than 8 MB.', 413);
  }
  const type = mediaType(input.filename, input.contentType);
  const hash = await governanceSha256(input.bytes);
  let pages: string[];
  if (type === 'application/pdf') pages = await pdfText(input.bytes);
  else {
    try { pages = [new TextDecoder('utf-8', { fatal: true }).decode(input.bytes)]; }
    catch { throw new GovernanceError('document_encoding_invalid', 'Text documents must use UTF-8 encoding.'); }
    if (pages[0].length > GOVERNANCE_LIMITS.characters) throw new GovernanceError('document_text_too_large', 'The document exceeds the 200,000-character limit.');
  }
  const lines = canonicalLines(pages, type === 'application/pdf');
  const text = lines.map(line => line.text).join('\n');
  return {
    id: input.id, hash, textHash: await governanceSha256(text), filename: input.filename,
    mediaType: type, pages: pages.length, lines, text, extractionVersion: GOVERNANCE_EXTRACTION_VERSION,
  };
}

export function chunkGovernanceDocuments(documents: readonly ExtractedDocument[]): GovernanceChunk[] {
  if (!documents.length || documents.length > GOVERNANCE_LIMITS.documents) throw new GovernanceError('document_count_exceeded', 'Use between one and ten approved source documents.');
  if (new Set(documents.map(document => document.id)).size !== documents.length) throw new GovernanceError('document_id_duplicate', 'The source manifest contains a duplicate document.');
  if (documents.reduce((sum, document) => sum + document.text.length, 0) > GOVERNANCE_LIMITS.bundleCharacters) {
    throw new GovernanceError('document_bundle_too_large', 'This generation supports up to 200,000 extracted characters across all source documents.');
  }
  const chunks: GovernanceChunk[] = [];
  const coreLimit = GOVERNANCE_LIMITS.chunkCharacters - 2_000;
  for (const document of documents) {
    let current: GovernanceLine[] = [], length = 0;
    const flush = () => {
      if (!current.length) return;
      const firstLine = current[0].number, lastLine = current[current.length - 1].number;
      chunks.push({ id: `${document.id}:${firstLine}-${lastLine}`, documentId: document.id, documentHash: document.hash,
        firstLine, lastLine, text: current.map(line => line.text).join('\n'), lines: current });
      current = []; length = 0;
    };
    for (const line of document.lines) {
      if (!Number.isInteger(line.number) || line.number < 1 || line.text.length > GOVERNANCE_LIMITS.lineCharacters) throw new GovernanceError('document_index_invalid', 'The indexed source lines are invalid. Re-import the document.');
      if (current.length && length + line.text.length + 1 > coreLimit) flush();
      current.push(line); length += line.text.length + (current.length > 1 ? 1 : 0);
    }
    flush();
  }
  if (!chunks.length) throw new GovernanceError('document_text_unreadable', 'No indexed source text was found.');
  for (const chunk of chunks) {
    const document = documents.find(item => item.id === chunk.documentId)!;
    const before: GovernanceLine[] = [], after: GovernanceLine[] = [];
    let beforeSize = 0, afterSize = 0;
    for (let index = chunk.firstLine - 2; index >= 0; index--) {
      const line = document.lines[index];
      if (beforeSize + line.text.length + 1 > 1_000) break;
      before.unshift(line); beforeSize += line.text.length + 1;
    }
    for (let index = chunk.lastLine; index < document.lines.length; index++) {
      const line = document.lines[index];
      if (afterSize + line.text.length + 1 > 1_000) break;
      after.push(line); afterSize += line.text.length + 1;
    }
    chunk.contextBefore = before;
    chunk.contextAfter = after;
  }
  return chunks;
}
