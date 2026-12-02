import mammoth from 'mammoth';
import { ocrImage } from './ocr.js';

export async function docxToText(buf: Buffer): Promise<string> {
  const { value } = await mammoth.extractRawText({ buffer: buf });
  return value;
}

/** Reconstructs lines from the PDF text layer by grouping glyph runs on the same baseline. */
export async function pdfToText(buf: Buffer): Promise<string> {
  // Lazy: pdfjs probes for a native canvas on load, which the API server never needs.
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({
    data: new Uint8Array(buf),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  }).promise;
  const pages: string[] = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rows = new Map<number, Array<{ x: number; s: string }>>();
    for (const item of content.items) {
      if (!('str' in item) || !item.str) continue;
      const y = Math.round(item.transform[5] as number);
      const x = item.transform[4] as number;
      const row = rows.get(y) ?? [];
      row.push({ x, s: item.str });
      rows.set(y, row);
    }
    const lines = [...rows.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, row]) =>
        row
          .sort((a, b) => a.x - b.x)
          .map((r) => r.s)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim(),
      );
    pages.push(lines.join('\n'));
  }
  await doc.destroy();
  return pages.join('\n');
}

/**
 * Scanned PDFs carry their page as an embedded JPEG (DCTDecode). The stream is
 * a complete JPEG file, so it can go straight to OCR without rasterizing.
 */
export function extractEmbeddedJpegs(buf: Buffer): Buffer[] {
  const out: Buffer[] = [];
  const SOI = Buffer.from([0xff, 0xd8, 0xff]);
  const EOI = Buffer.from([0xff, 0xd9]);
  let from = 0;
  for (;;) {
    const start = buf.indexOf(SOI, from);
    if (start < 0) break;
    const streamEnd = buf.indexOf(Buffer.from('endstream'), start);
    const searchLimit = streamEnd > 0 ? streamEnd : buf.length;
    const end = buf.subarray(0, searchLimit).lastIndexOf(EOI);
    if (end <= start) break;
    out.push(buf.subarray(start, end + 2));
    from = end + 2;
  }
  return out;
}

export async function pdfToTextWithOcr(buf: Buffer): Promise<{ text: string; extraction: 'text' | 'ocr' }> {
  const text = await pdfToText(buf);
  if (text.replace(/\s/g, '').length > 20) return { text, extraction: 'text' };
  const images = extractEmbeddedJpegs(buf);
  if (images.length === 0) return { text, extraction: 'text' };
  const parts: string[] = [];
  for (const img of images) parts.push(await ocrImage(img));
  return { text: parts.join('\n'), extraction: 'ocr' };
}
