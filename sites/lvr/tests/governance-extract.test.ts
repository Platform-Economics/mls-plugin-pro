import test from 'node:test';
import assert from 'node:assert/strict';
import { extractGovernanceDocument, chunkGovernanceDocuments } from '../lib/lvr/governance-extract';
import { GOVERNANCE_LIMITS, governanceSha256 } from '../lib/lvr/governance-types';

const textUpload = (text: string, filename = 'agreement.txt') => ({ id: 'doc-test', filename, contentType: 'text/plain', bytes: new TextEncoder().encode(text) });

// A complete, born-digital PDF fixture; extraction exercises the real PDF.js parser.
function pdf(pages: string[]): Uint8Array {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const [index, text] of pages.entries()) {
    const stream = `BT /F1 12 Tf 40 700 Td (${text.replace(/[\\()]/g, value => `\\${value}`)}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let content = '%PDF-1.4\n', offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(content.length); content += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = content.length;
  content += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  content += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  content += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(content);
}

test('text imports produce immutable byte/text hashes and stable extracted line numbers', async () => {
  const input = textUpload('MLS display rules.\r\n\r\nKeep the source and listing broker visible.\r\n');
  const document = await extractGovernanceDocument(input);
  assert.equal(document.hash, await governanceSha256(input.bytes));
  assert.equal(document.textHash, await governanceSha256(document.text));
  assert.deepEqual(document.lines, [
    { number: 1, page: null, text: 'MLS display rules.' },
    { number: 2, page: null, text: 'Keep the source and listing broker visible.' },
  ]);
  assert.equal(document.text, 'MLS display rules.\nKeep the source and listing broker visible.');
});

test('Markdown MIME aliases use the text parser while preserving type and encoding checks', async () => {
  const content='# MLS display agreement\nKeep the listing broker and source visible.';
  for(const filename of ['agreement.md','agreement.markdown']) {
    for(const contentType of ['text/markdown','text/x-markdown','text/md','text/x-md','application/markdown','application/x-markdown','TEXT/X-MARKDOWN; charset=UTF-8']) {
      const document=await extractGovernanceDocument({...textUpload(content,filename),contentType});
      assert.equal(document.mediaType,'text/markdown');
      assert.equal(document.text,content);
      assert.equal(document.hash,await governanceSha256(new TextEncoder().encode(content)));
    }
  }
  await assert.rejects(extractGovernanceDocument({...textUpload(content,'agreement.md'),contentType:'application/pdf'}),{code:'document_type_unsupported'});
  await assert.rejects(extractGovernanceDocument({...textUpload(content,'agreement.md'),contentType:'text/html'}),{code:'document_type_unsupported'});
  await assert.rejects(extractGovernanceDocument({...textUpload(content,'agreement.md'),contentType:'text/x-markdown',bytes:Uint8Array.of(0xff,0xfe,0x61)}),{code:'document_encoding_invalid'});
  await assert.rejects(extractGovernanceDocument({...textUpload('A binary payload must not become document text.\u0000','agreement.md'),contentType:'text/x-markdown'}),{code:'document_text_incomplete'});
});

test('a real two-page PDF preserves page provenance and makes no network request', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Extraction must not fetch document resources.'); };
  try {
    const document = await extractGovernanceDocument({ id: 'pdf-test', filename: 'terms.pdf', contentType: 'application/pdf', bytes: pdf([
      'All listings must preserve the source attribution.',
      'An agent must obtain consent before sending invitations.',
    ]) });
    assert.equal(document.pages, 2);
    assert.equal(document.lines[0].page, 1);
    assert.equal(document.lines.at(-1)?.page, 2);
    assert.ok(document.text.includes('preserve the source attribution'));
    assert.ok(document.text.includes('obtain consent'));
  } finally { globalThis.fetch = originalFetch; }
});

test('a PDF with an unreadable page rejects the complete import instead of dropping that page', async () => {
  await assert.rejects(extractGovernanceDocument({ id: 'blank-page', filename: 'terms.pdf', contentType: 'application/pdf', bytes: pdf([
    'An agent must preserve every display attribution.', '',
  ]) }), { code: 'document_text_unreadable' });
});

test('page, byte, encoding, type and complete-PDF limits fail before a usable document is returned', async () => {
  await assert.rejects(extractGovernanceDocument({ id: 'too-many', filename: 'terms.pdf', contentType: 'application/pdf', bytes: pdf(Array(81).fill('All MLS records must retain their attribution.')) }), { code: 'document_pages_exceeded' });
  await assert.rejects(extractGovernanceDocument({ ...textUpload('x'), bytes: new Uint8Array(GOVERNANCE_LIMITS.bytes + 1) }), { code: 'document_size_exceeded' });
  await assert.rejects(extractGovernanceDocument({ ...textUpload('x'), bytes: Uint8Array.of(0xff, 0xfe, 0x61) }), { code: 'document_encoding_invalid' });
  await assert.rejects(extractGovernanceDocument(textUpload('An imported document is not automatically an approved term.', 'terms.docx')), { code: 'document_type_unsupported' });
  await assert.rejects(extractGovernanceDocument({ ...textUpload('An HTML page is not a plain text file.'), contentType: 'text/html' }), { code: 'document_type_unsupported' });
  await assert.rejects(extractGovernanceDocument({ id: 'truncated', filename: 'terms.pdf', contentType: 'application/pdf', bytes: pdf(['All results require source attribution.']).slice(0, -20) }), { code: 'document_pdf_incomplete' });
  await assert.rejects(extractGovernanceDocument(textUpload('A'.repeat(GOVERNANCE_LIMITS.characters + 1))), { code: 'document_text_too_large' });
});

test('canonical chunking covers every source line once with bounded requests and stable IDs', async () => {
  const text = Array.from({ length: 60 }, (_, index) => `Term ${index + 1}: ` + 'A member must preserve the listing attribution and source. '.repeat(4)).join('\n');
  const document = await extractGovernanceDocument(textUpload(text));
  const chunks = chunkGovernanceDocuments([document]);
  assert.ok(chunks.length > 1);
  assert.deepEqual(chunks.flatMap(chunk => chunk.lines), document.lines);
  assert.ok(chunks.every(chunk => chunk.text.length <= GOVERNANCE_LIMITS.chunkCharacters));
  assert.ok(chunks.every(chunk => [...(chunk.contextBefore ?? []), ...chunk.lines, ...(chunk.contextAfter ?? [])].map(line => line.text).join('\n').length <= GOVERNANCE_LIMITS.chunkCharacters));
  assert.ok(chunks[0].contextAfter?.length);
  assert.ok(chunks[1].contextBefore?.length);
  assert.deepEqual(chunks, chunkGovernanceDocuments([document]));
  assert.throws(() => chunkGovernanceDocuments([document, document]), { code: 'document_id_duplicate' });
});
