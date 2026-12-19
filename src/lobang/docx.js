// Word (.docx) files for Get Lobang, read and written in the browser with no library and
// no network: a .docx is a zip of XML files. Reading takes the text of word/document.xml
// (paragraphs, and table cells separated by " | "); writing makes a plain report with
// headings, paragraphs, tables and links. Unzipping uses the browser's own
// DecompressionStream; the written zip is stored uncompressed.

// ---- zip ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// The named file inside a zip, or null when it is not there. Throws on a file that is not a zip.
export async function unzipEntry(input, wanted) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== wanted) continue;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) return data;
    if (method === 8) return inflateRaw(data);
    throw new Error(`unsupported zip compression ${method}`);
  }
  return null;
}

// Stored (uncompressed) zip of { name: string | Uint8Array }.
export function zip(files) {
  const enc = new TextEncoder();
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, body] of Object.entries(files)) {
    const nameBytes = enc.encode(name), data = typeof body === 'string' ? enc.encode(body) : body;
    const crc = crc32(data);
    const head = new Uint8Array(30 + nameBytes.length), hv = new DataView(head.buffer);
    hv.setUint32(0, 0x04034b50, true); hv.setUint16(4, 20, true); hv.setUint16(6, 0x0800, true); hv.setUint16(12, 0x21, true);
    hv.setUint32(14, crc, true); hv.setUint32(18, data.length, true); hv.setUint32(22, data.length, true);
    hv.setUint16(26, nameBytes.length, true); head.set(nameBytes, 30);
    const cen = new Uint8Array(46 + nameBytes.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, offset, true); cen.set(nameBytes, 46);
    locals.push(head, data); centrals.push(cen);
    offset += head.length + data.length;
  }
  const cenSize = centrals.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, centrals.length, true); ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, cenSize, true); ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cenSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) { out.set(part, at); at += part.length; }
  return out;
}

// ---- reading ----

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m));

// The words of word/document.xml: one line per paragraph, a table row on one line with its
// cells separated by " | ".
export function documentXmlText(xml) {
  let out = '', inText = false, cellDepth = 0;
  for (const m of String(xml).matchAll(/<(\/?)([A-Za-z0-9:]+)[^>]*?(\/?)>|([^<]+)/g)) {
    const [, close, tag, self, text] = m;
    if (text !== undefined) { if (inText) out += unescapeXml(text); continue; }
    if (tag === 'w:t') inText = !close && !self;
    else if (tag === 'w:tab' && !close) out += '\t';
    else if ((tag === 'w:br' || tag === 'w:cr') && !close) out += '\n';
    else if (tag === 'w:tc') { cellDepth += close ? -1 : self ? 0 : 1; if (close) out = out.replace(/[ /]+$/, '') + ' | '; }
    else if (tag === 'w:tr' && close) out = out.replace(/ \| $/, '') + '\n';
    else if (tag === 'w:p' && (close || self)) out += cellDepth > 0 ? ' / ' : '\n';
  }
  return out.replace(/ \/ \| /g, ' | ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function readDocxText(bytes) {
  const xml = await unzipEntry(bytes, 'word/document.xml');
  if (!xml) throw new Error('no word/document.xml');
  return documentXmlText(new TextDecoder().decode(xml));
}

// ---- writing ----

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL_LINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';
const safeUrl = u => (/^https?:\/\/[^\s<>"]+$/i.test(String(u || '')) ? String(u) : '');

// A report built piece by piece. A run is a string or { text, bold, italic, color, size, link }.
export function createDocx() {
  const body = [], links = [];
  function run(r) {
    const x = typeof r === 'string' ? { text: r } : r;
    // Child order follows Word's schema (b, i, color, sz, u), or Word reports the file as damaged.
    const props = [x.bold ? '<w:b/>' : '', x.italic ? '<w:i/>' : '', x.color || x.link ? `<w:color w:val="${x.color || '1F4E79'}"/>` : '', x.size ? `<w:sz w:val="${x.size}"/><w:szCs w:val="${x.size}"/>` : '', x.link ? '<w:u w:val="single"/>' : ''].join('');
    const lines = String(x.text ?? '').split('\n');
    const xml = `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${lines.map((l, i) => `${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(l)}</w:t>`).join('')}</w:r>`;
    const url = safeUrl(x.link);
    if (!url) return xml;
    links.push(url);
    return `<w:hyperlink r:id="rLink${links.length}">${xml}</w:hyperlink>`;
  }
  const para = (runs, { align = '', after = 120, shade = '', keep = false } = {}) => {
    const pPr = `<w:pPr>${keep ? '<w:keepNext/>' : ''}${shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>` : ''}<w:spacing w:after="${after}"/>${align ? `<w:jc w:val="${align}"/>` : ''}</w:pPr>`;
    return `<w:p>${pPr}${[].concat(runs).map(run).join('')}</w:p>`;
  };
  const cell = (content, { width, fill = '', bold = false } = {}) => {
    const runs = [].concat(content).map(r => (bold ? { ...(typeof r === 'string' ? { text: r } : r), bold: true } : r));
    return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr>${para(runs, { after: 0 })}</w:tc>`;
  };
  const border = side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="A6B4C8"/>`;
  const api = {
    title(text) { body.push(para({ text, bold: true, size: 36, color: '1F3A5F' }, { after: 80 })); return api; },
    heading(text, level = 1) { body.push(para({ text, bold: true, size: level === 1 ? 30 : 24, color: '1F3A5F' }, { after: 100, keep: true })); return api; },
    para(runs, opts) { body.push(para(runs, opts)); return api; },
    // rows: arrays of cells (string or runs). widths in twentieths of a point, adding up to the text width.
    table(rows, { widths, header = false, labelColumn = false } = {}) {
      if (!rows.length) return api;
      const cols = widths || rows[0].map(() => Math.floor(9638 / rows[0].length));
      const trs = rows.map((r, i) => `<w:tr>${i === 0 && header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${r.map((c, j) => cell(c, { width: cols[j], fill: i === 0 && header ? 'DCE6F2' : labelColumn && j === 0 ? 'F2F5F9' : '', bold: (i === 0 && header) || (labelColumn && j === 0) })).join('')}</w:tr>`);
      body.push(`<w:tbl><w:tblPr><w:tblW w:w="${cols.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${cols.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${trs.join('')}</w:tbl>`, para('', { after: 120 }));
      return api;
    },
    pageBreak() { body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); return api; },
    bytes() {
      const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
      const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei" w:cs="Calibri"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="en-MY"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`;
      const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${links.map((u, i) => `<Relationship Id="rLink${i + 1}" Type="${REL_LINK}" Target="${esc(u)}" TargetMode="External"/>`).join('')}</Relationships>`;
      return zip({
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
        '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        'word/document.xml': doc,
        'word/styles.xml': styles,
        'word/_rels/document.xml.rels': rels,
      });
    },
  };
  return api;
}
