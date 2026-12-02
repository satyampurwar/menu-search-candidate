import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { parseMenuCsv } from './parsers/csv.js';
import { docxToText, pdfToTextWithOcr } from './parsers/documents.js';
import { parseMenuText } from './parsers/menuText.js';
import { fixMojibake } from '../menu/text.js';
import type { ParsedDocument, SourceFormat } from './types.js';

export interface TenantFiles {
  tenantId: string;
  files: string[];
}

/** seed/menus/<tenantId>/<file>: the folder, not the file contents, decides ownership. */
export function discoverTenantFiles(menuDir: string): TenantFiles[] {
  return readdirSync(menuDir)
    .filter((d) => statSync(join(menuDir, d)).isDirectory())
    .sort()
    .map((tenantId) => ({
      tenantId,
      files: readdirSync(join(menuDir, tenantId))
        .filter((f) => ['.csv', '.docx', '.pdf'].includes(extname(f).toLowerCase()))
        .sort()
        .map((f) => join(menuDir, tenantId, f)),
    }));
}

export function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export async function parseDocument(absPath: string, rootDir: string): Promise<ParsedDocument> {
  const buf = readFileSync(absPath);
  const format = extname(absPath).slice(1).toLowerCase() as SourceFormat;
  const base = {
    path: relative(rootDir, absPath),
    format,
    sha256: sha256(buf),
  };

  if (format === 'csv') {
    const restaurants = parseMenuCsv(fixMojibake(buf.toString('utf8')));
    return { ...base, extraction: 'text', dedicated: restaurants.length === 1, restaurants };
  }

  let text: string;
  let extraction: 'text' | 'ocr' = 'text';
  if (format === 'docx') {
    text = await docxToText(buf);
  } else {
    ({ text, extraction } = await pdfToTextWithOcr(buf));
  }
  const restaurant = parseMenuText(fixMojibake(text));
  return { ...base, extraction, dedicated: true, restaurants: restaurant ? [restaurant] : [] };
}
