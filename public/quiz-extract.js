// 자동 퀴즈: 교사 브라우저에서 수업 자료의 글을 뽑는다(설계서 7-6 1항, 어드바이저 D-Q01-4, D-Q02-4).
// - 글 뽑기는 브라우저에서 한다(Vercel 요청 크기 4.5MB 한도). 서버에는 뽑은 글만 보낸다
// - PDF 는 pdf.js 글 층, HWPX 와 PPTX 는 파일 안 XML, HWP 는 @rhwp/core
// - 쪽마다 상태: ok(글 있음), short(공백 뺀 글 20자 미만, 표시만 하고 보내지 않음),
//   empty(글 층이 아예 없음, OCR 후보), image(사진, OCR 후보), failed(뽑기 실패, OCR 하지 않고 까닭을 보임)
// - OCR 은 교사가 그 쪽을 골라 눌렀을 때만 보낸다(이 모듈은 후보 표시까지만)
// 외부 코드는 쭘과 같은 고정 판과 sha256 으로 확인하고 받는다(AIroom public/zzoom/convert/vendor.js 와 같은 값).

const JSD = 'https://cdn.jsdelivr.net/npm/';
export const VENDOR = {
  pdfjs: {
    lib: JSD + 'pdfjs-dist@6.5.438/build/pdf.min.mjs', libSha256: '3a88402882cfa3e7e72c2c9b5149f52f0f88baf1c5b62aa11a41abdbc2072440',
    worker: JSD + 'pdfjs-dist@6.5.438/build/pdf.worker.min.mjs', workerSha256: '1e64c8240e54735ec5913b37acd5134747799cb8c6bb3777c70adbc01232d2aa'
  },
  rhwp: {
    js: JSD + '@rhwp/core@0.9.1/rhwp.js', jsSha256: '75eaf7070854c66d31b2223558a4128d05d00dff46b51051ec943cfe250c6365',
    wasm: JSD + '@rhwp/core@0.9.1/rhwp_bg.wasm', wasmSha256: 'e2e56dfd387ffee5b0995d23e4a0086001407f12a045820eb61bd6a506c9abc1'
  }
};

export const SHORT_CHARS = 20;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_PAGES = 200;
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];

export class ExtractError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// 공백을 뺀 글자 수로 쪽 상태를 정한다. 글 층이 아예 없으면(empty) OCR 후보, 짧으면(short) 표시만.
export function classifyPage(text, { image = false, failed = '' } = {}) {
  if (failed) return { status: 'failed', ocrCandidate: false, reason: failed };
  const chars = String(text || '').replace(/\s+/g, '').length;
  if (image) return { status: 'image', chars, ocrCandidate: true };
  if (chars === 0) return { status: 'empty', chars, ocrCandidate: true };
  if (chars < SHORT_CHARS) return { status: 'short', chars, ocrCandidate: false };
  return { status: 'ok', chars, ocrCandidate: false };
}

const page = (n, text, opt) => ({ n, text: String(text || '').trim(), ...classifyPage(text, opt) });

// 붙여넣은 글: 한 쪽으로 본다
export function extractFromText(text) {
  return { kind: 'text', pages: [page(1, text)] };
}

// 서버로 보낼 글: 교사가 고른 쪽(기본: ok 와 short 가 아닌 글 있는 쪽 전부)만 이어 붙인다. empty, image, failed 는 글이 없어 빠진다.
export function buildSourceText(pages, selected) {
  const pick = selected ? new Set(selected) : null;
  return pages.filter(p => (pick ? pick.has(p.n) : p.status === 'ok') && p.text)
    .map(p => p.text).join('\n\n').slice(0, 20000);
}

export function summarize(pages) {
  const c = { ok: 0, short: 0, empty: 0, image: 0, failed: 0 };
  for (const p of pages) c[p.status] = (c[p.status] || 0) + 1;
  return { ...c, total: pages.length, ocrCandidates: pages.filter(p => p.ocrCandidate).map(p => p.n) };
}

// ---- XML ----
export function unescapeXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');   // &amp; 는 마지막(먼저 풀면 이중 디코딩)
}
// 문단 태그 안의 글 태그를 모아 문단마다 한 줄로
export function xmlParagraphs(xml, paraTag, textTag) {
  const out = [];
  const pre = new RegExp(`<${paraTag}[\\s>][\\s\\S]*?</${paraTag}>`, 'g');
  const tre = new RegExp(`<${textTag}(?:\\s[^>]*)?>([\\s\\S]*?)</${textTag}>`, 'g');
  for (const m of xml.match(pre) || []) {
    let line = '', t;
    tre.lastIndex = 0;
    while ((t = tre.exec(m))) line += unescapeXml(t[1].replace(/<[^>]+>/g, ''));
    if (line.trim()) out.push(line.trim());
  }
  return out.join('\n');
}

// ---- ZIP(HWPX, PPTX): 중앙 디렉터리를 읽고 deflate-raw 는 브라우저 DecompressionStream 으로 푼다 ----
export async function readZip(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ExtractError('bad_zip', '파일을 열 수 없어요(압축 형식이 아님).');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8');
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new ExtractError('bad_zip', '파일 목록이 깨졌어요.');
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    entries.set(name, { method, csize, off });
    p += 46 + nlen + xlen + clen;
  }
  async function text(name) {
    const e = entries.get(name);
    if (!e) return null;
    const lnlen = dv.getUint16(e.off + 26, true), lxlen = dv.getUint16(e.off + 28, true);
    const data = u8.subarray(e.off + 30 + lnlen + lxlen, e.off + 30 + lnlen + lxlen + e.csize);
    if (e.method === 0) return dec.decode(data);
    if (e.method !== 8) throw new ExtractError('bad_zip', '지원하지 않는 압축 방식이에요.');
    const ds = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return dec.decode(await new Response(ds).arrayBuffer());
  }
  return { names: [...entries.keys()], text };
}

const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true });

export async function extractHwpx(buf) {
  const z = await readZip(buf);
  const secs = z.names.filter(n => /^Contents\/section\d+\.xml$/i.test(n)).sort(natural);
  if (!secs.length) throw new ExtractError('bad_hwpx', '한/글(HWPX) 본문을 찾지 못했어요.');
  // HWPX 는 쪽 구분을 파일에 확정해 두지 않으므로 구역(section)을 한 쪽으로 본다
  const pages = [];
  for (const [i, n] of secs.entries()) pages.push(page(i + 1, xmlParagraphs(await z.text(n), 'hp:p', 'hp:t')));
  return { kind: 'hwpx', pages };
}

export async function extractPptx(buf) {
  const z = await readZip(buf);
  const slides = z.names.filter(n => /^ppt\/slides\/slide\d+\.xml$/i.test(n)).sort(natural);
  if (!slides.length) throw new ExtractError('bad_pptx', '발표 자료(PPTX) 쪽을 찾지 못했어요.');
  const pages = [];
  for (const [i, n] of slides.slice(0, MAX_PAGES).entries()) {
    const xml = await z.text(n);
    const txt = xmlParagraphs(xml, 'a:p', 'a:t');
    pages.push(page(i + 1, txt, { image: !txt.replace(/\s+/g, '') && /<p:pic[\s>]/.test(xml) }));
  }
  return { kind: 'pptx', pages };
}

// ---- 고정 판 외부 코드 받기(sha256 확인) ----
async function sha256Hex(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function fetchVerified(url, sha) {
  const r = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!r.ok) throw new ExtractError('vendor_fetch', '글 뽑기 도구를 받지 못했어요. 인터넷 연결을 확인해 주세요.');
  const buf = await r.arrayBuffer();
  if ((await sha256Hex(buf)) !== sha) throw new ExtractError('vendor_hash', '받은 도구가 예상과 달라 멈췄어요.');
  return buf;
}
async function importVerified(url, sha) {
  const buf = await fetchVerified(url, sha);
  const u = URL.createObjectURL(new Blob([buf], { type: 'text/javascript' }));
  try { return await import(/* @vite-ignore */ u); } finally { setTimeout(() => URL.revokeObjectURL(u), 60000); }
}
// 구형 브라우저(Chrome 148 미만)에는 Math.sumPrecise 가 없어 pdf.js 가 권한 잠금 PDF 에서 멈춘다(R4-1, 실물 대조). 문서 올리기(convert/pdf.js)와 같게
// 해시를 확인한 본체와 worker 바이트 앞에 정의를 붙인다. worker 는 따로 돌아 페이지에만 넣으면 소용없다
const POLY = new TextEncoder().encode('if(!Math.sumPrecise){Math.sumPrecise=function(it){let s=0,c=0;for(const x of it){const t=s+x;c+=Math.abs(s)>=Math.abs(x)?(s-t)+x:(x-t)+s;s=t}return s+c}}\n');
const withPoly = buf => { const b = new Uint8Array(buf), o = new Uint8Array(POLY.length + b.length); o.set(POLY); o.set(b, POLY.length); return o; };
let pdfjsP = null, rhwpP = null;
function loadPdfjs() {
  return pdfjsP ||= (async () => {
    const [lbuf, wbuf] = await Promise.all([fetchVerified(VENDOR.pdfjs.lib, VENDOR.pdfjs.libSha256), fetchVerified(VENDOR.pdfjs.worker, VENDOR.pdfjs.workerSha256)]);
    const u = URL.createObjectURL(new Blob([withPoly(lbuf)], { type: 'text/javascript' }));
    let lib; try { lib = await import(/* @vite-ignore */ u); } finally { setTimeout(() => URL.revokeObjectURL(u), 60000); }
    lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([withPoly(wbuf)], { type: 'text/javascript' }));
    return lib;
  })().catch(e => { pdfjsP = null; throw e; });
}
function loadRhwp() {
  return rhwpP ||= (async () => {
    const mod = await importVerified(VENDOR.rhwp.js, VENDOR.rhwp.jsSha256);
    const wasm = await fetchVerified(VENDOR.rhwp.wasm, VENDOR.rhwp.wasmSha256);
    if (typeof mod.default === 'function') await mod.default({ module_or_path: wasm });
    return mod;
  })().catch(e => { rhwpP = null; throw e; });
}

export async function extractPdf(buf) {
  const pdfjs = await loadPdfjs();
  return readPdf(pdfjs, buf);
}
// 도구를 받아 쓴다(시험하기 쉽게). 닫기는 문서가 아니라 task 로 한다: pdf.js 6 에는 doc.destroy 가 없다(2026-12-13 운영에서 PDF 가 모두 실패)
// 글꼴을 담지 않은 한글 PDF 는 글자표(cMap)가 있어야 글이 나온다. 문서 올리기(convert/pdf.js)와 같은 저장소 사본을 쓴다
const CMAP = { cMapUrl: new URL('./vendor/pdfjs-dist-6.5.438/cmaps/', import.meta.url).href, cMapPacked: true };
export async function readPdf(pdfjs, buf) {
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, ...CMAP });
  let doc;
  try { doc = await task.promise; }
  catch { throw new ExtractError('bad_pdf', 'PDF 를 열 수 없어요(깨졌거나 암호가 걸린 파일).'); }
  if (!doc.numPages) { try { await task.destroy(); } catch { /* 무시 */ } throw new ExtractError('no_pages', '쪽이 없는 문서예요. 다른 파일을 골라 주세요.'); }
  const n = Math.min(doc.numPages, MAX_PAGES), pages = [];
  for (let i = 1; i <= n; i++) {
    try {
      const pg = await doc.getPage(i);
      const tc = await pg.getTextContent();
      let line = '';
      for (const it of tc.items) line += (it.str || '') + (it.hasEOL ? '\n' : '');
      pages.push(page(i, line));
      pg.cleanup();
    } catch { pages.push(page(i, '', { failed: '이 쪽을 읽지 못했어요.' })); }
  }
  const truncated = doc.numPages > MAX_PAGES;
  try { await task.destroy(); } catch { /* 글은 이미 뽑았다. 닫기 실패로 버리지 않는다 */ }
  return { kind: 'pdf', pages, truncated };
}

// 글자 읽기(OCR)에 보낼 그림 한 장: 사진 파일이면 그대로 줄이고, PDF 면 그 쪽을 그린다. 긴 변 2000px, JPEG(서버 상한 4MB 안)
let pdfOpen = { file: null, task: null };
export async function pageImage(file, n, { edge = 2000, quality = 0.85 } = {}) {
  const ext = extOf(file.name);
  let src, w, h;
  if (ext === 'pdf') {
    // 같은 파일은 한 번만 연다(작은 그림을 쪽마다 그릴 때 매번 다시 읽지 않게, R4 재확인). 다른 파일이 오면 앞 것을 닫는다
    if (pdfOpen.file !== file) {
      try { await pdfOpen.task?.destroy(); } catch { /* 무시 */ }
      const pdfjs = await loadPdfjs();
      pdfOpen = { file, task: pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, ...CMAP }) };
    }
    {
      const pg = await (await pdfOpen.task.promise).getPage(n);
      const v0 = pg.getViewport({ scale: 1 }), scale = Math.min(3, edge / Math.max(v0.width, v0.height));
      const vp = pg.getViewport({ scale });
      src = document.createElement('canvas'); src.width = Math.ceil(vp.width); src.height = Math.ceil(vp.height);
      const g = src.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, src.width, src.height);
      await pg.render({ canvasContext: g, viewport: vp }).promise;
      w = src.width; h = src.height;
      pg.cleanup();
    }
  } else {
    src = await createImageBitmap(file); w = src.width; h = src.height;
  }
  const k = Math.min(1, edge / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(src, 0, 0, c.width, c.height);
  return new Promise((ok, bad) => c.toBlob(b => b ? ok(b) : bad(new ExtractError('draw_failed', '그림을 만들지 못했어요.')), 'image/jpeg', quality));
}
export const ocrPage = (p, text) => ({ ...p, text: String(text || '').trim(), ...classifyPage(text), ocr: true });

// rhwp 0.9 의 getPageText 는 글을 JSON 글자열로 감싸 돌려준다("\r\n백암…" 처럼, R4-1 실물 대조). 한 번 풀고 줄바꿈을 정리한다
export function hwpText(v) {
  let t = String(v ?? '');
  if (/^\s*"/.test(t)) { try { const x = JSON.parse(t); if (typeof x === 'string') t = x; } catch { /* 감싼 글이 아니면 그대로 */ } }
  return t.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// HWP 5.x: @rhwp/core. 쪽마다 글을 꺼내는 함수 이름이 판마다 다를 수 있어 있는 것을 쓴다(Q01-laneB: getPageText).
export async function extractHwp(buf) {
  const mod = await loadRhwp();
  const Doc = mod.HwpDocument || mod.Document;
  if (!Doc) throw new ExtractError('hwp_unsupported', '이 한/글 파일 형식은 아직 글을 뽑을 수 없어요. HWPX 로 저장해 올려 주세요.');
  let d;
  try { d = new Doc(new Uint8Array(buf)); } catch { throw new ExtractError('bad_hwp', '한/글(HWP) 파일을 열 수 없어요.'); }
  const count = Math.min(Number(d.pageCount?.() ?? d.page_count?.() ?? 0), MAX_PAGES);
  const getText = (d.getPageText || d.get_page_text)?.bind(d);
  if (!count || !getText) throw new ExtractError('hwp_unsupported', '이 한/글 파일은 글을 뽑을 수 없어요. HWPX 로 저장해 올려 주세요.');
  const pages = [];
  for (let i = 0; i < count; i++) {
    try { pages.push(page(i + 1, hwpText(getText(i)))); }
    catch { pages.push(page(i + 1, '', { failed: '이 쪽을 읽지 못했어요.' })); }
  }
  try { d.free?.(); } catch { /* 무시 */ }
  return { kind: 'hwp', pages };
}

// 사진: 글 층이 없는 그림이라 OCR 후보 한 쪽
export function extractImage(file) {
  return { kind: 'image', pages: [{ ...page(1, '', { image: true }), name: file?.name || '' }] };
}

export function extOf(name) { return String(name || '').toLowerCase().split('.').pop(); }

// 파일 하나 → {kind, pages, error?}. 뽑기 실패는 던지지 않고 failed 쪽 하나로 돌려준다(실패를 "글 없음"으로 보지 않음).
export async function extractFromFile(file) {
  const ext = extOf(file.name);
  try {
    if (file.size > MAX_FILE_BYTES) throw new ExtractError('too_big', '파일이 너무 커요(50MB 까지).');
    if (IMAGE_EXT.includes(ext)) return extractImage(file);
    const buf = await file.arrayBuffer();
    if (ext === 'pdf') return await extractPdf(buf);
    if (ext === 'hwpx') return await extractHwpx(buf);
    if (ext === 'pptx') return await extractPptx(buf);
    if (ext === 'hwp') return await extractHwp(buf);
    if (ext === 'txt') return extractFromText(new TextDecoder('utf-8').decode(buf));
    throw new ExtractError('unsupported', '이 파일 형식은 아직 지원하지 않아요(PDF, 한/글, PPTX, 사진, TXT).');
  } catch (e) {
    const reason = e instanceof ExtractError ? e.message : '파일을 읽는 중 문제가 생겼어요.';
    return { kind: ext || 'file', pages: [page(1, '', { failed: reason })], error: e.code || 'extract_failed' };
  }
}
