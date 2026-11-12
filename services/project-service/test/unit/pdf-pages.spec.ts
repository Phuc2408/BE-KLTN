import { deflateSync } from 'node:zlib';
import { countPdfPages, isPdf } from '../../src/modules/conferences/pdf-pages';

/** A minimal PDF whose page objects are written out in the open. */
function plainPdf(pages: number): Buffer {
  const kids = Array.from({ length: pages }, (_, index) => `${index + 3} 0 R`).join(' ');
  const pageObjects = Array.from(
    { length: pages },
    (_, index) => `${index + 3} 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n`,
  ).join('');
  return Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n` +
      `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pages} >>\nendobj\n${pageObjects}%%EOF\n`,
    'latin1',
  );
}

/** Pages packed into a compressed object stream, as pdfLaTeX writes them. */
function objectStreamPdf(pages: number): Buffer {
  const packed = deflateSync(
    Buffer.from(
      `<</Type/Pages/Count ${pages}/Kids[]>>` +
        Array.from({ length: pages }, () => '<</Type/Page/Parent 2 0 R>>').join(''),
      'latin1',
    ),
  );
  const image = deflateSync(Buffer.from('/Type/Page '.repeat(5), 'latin1'));
  return Buffer.concat([
    Buffer.from('%PDF-1.5\n7 0 obj\n<</Type/ObjStm/N 3/First 10/Filter/FlateDecode>>\nstream\n'),
    packed,
    Buffer.from('\nendstream\nendobj\n8 0 obj\n<</Subtype/Image/Filter/FlateDecode>>\nstream\n'),
    image,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]);
}

describe('countPdfPages', () => {
  it('counts page objects written in the open', () => {
    expect(countPdfPages(plainPdf(3))).toBe(3);
  });

  it('counts pages inside compressed object streams, but not inside images', () => {
    expect(countPdfPages(objectStreamPdf(2))).toBe(2);
  });

  it('gives up on a file with no page it can read', () => {
    expect(countPdfPages(Buffer.from('%PDF-1.7\n%%EOF\n'))).toBeNull();
  });
});

describe('isPdf', () => {
  it('accepts a PDF header and rejects anything else', () => {
    expect(isPdf(plainPdf(1))).toBe(true);
    expect(isPdf(Buffer.from('<html></html>'))).toBe(false);
  });
});
