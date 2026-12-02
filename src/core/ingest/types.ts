export type SourceFormat = 'csv' | 'docx' | 'pdf';

export interface RawItem {
  name: string;
  description: string;
  priceRaw: string | null;
}

export interface RawRestaurant {
  name: string;
  address: string | null;
  hoursRaw: string | null;
  items: RawItem[];
}

/** What every parser produces, whatever the file format. */
export interface ParsedDocument {
  path: string;
  format: SourceFormat;
  sha256: string;
  extraction: 'text' | 'ocr';
  /** Single-restaurant documents (a PDF menu) beat multi-restaurant exports when fields conflict. */
  dedicated: boolean;
  restaurants: RawRestaurant[];
}
