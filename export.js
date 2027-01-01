/*
 * Makes PDF and Word files in the browser. Both start from a page already laid out on screen, so the files match
 * what the app shows. A Word file also carries the recipes themselves, so the app can open it again exactly.
 */
const Export = (() => {
  const utf8 = (s) => new TextEncoder().encode(s);
  const squash = async (bytes, kind) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream(kind))).arrayBuffer());
  const bytesOf = (dataUrl) => Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const hex = (n) => n.toString(16).toUpperCase().padStart(4, '0');
  function rgbOf(color) {
    const m = /rgba?\(([^)]+)\)/.exec(color);
    const [r, g, b, a = 1] = m ? m[1].split(/[ ,/]+/).filter(Boolean).map(Number) : [0, 0, 0];
    return { r, g, b, a };
  }

  /* Any stored picture as a plain color JPEG, which both kinds of file can hold. */
  async function jpeg(src) {
    const img = new Image();
    img.src = src;
    await img.decode();
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    let bytes = /^data:image\/jpeg;base64,/.test(src) ? bytesOf(src) : null;
    if (!bytes || partsIn(bytes) !== 3) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, w, h);
      g.drawImage(img, 0, 0);
      bytes = bytesOf(c.toDataURL('image/jpeg', 0.9));
    }
    return { bytes, w, h };
  }
  function partsIn(b) { // how many color channels a JPEG has
    for (let i = 2; i < b.length - 9 && b[i] === 0xff;) {
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return b[i + 9];
      i += 2 + b[i + 2] * 256 + b[i + 3];
    }
    return 0;
  }
  /* The part of a picture that shows when it is cropped to fill its box. */
  function crop(img, box) {
    const k = Math.max(box.width / img.naturalWidth, box.height / img.naturalHeight);
    const w = img.naturalWidth * k;
    const h = img.naturalHeight * k;
    return { w, h, x: (w - box.width) / 2, y: (h - box.height) / 2 };
  }

  /* ---------- PDF ---------- */

  const FACES = ['400-normal', '400-italic', '700-normal', '700-italic'];
  let faces = null;
  async function loadFaces() {
    faces ??= await Promise.all(FACES.map(async (name) => {
      const res = await fetch(`fonts/fira-sans-latin-${name}.ttf`);
      if (!res.ok) throw new Error(`font ${name}: ${res.status}`);
      const data = await res.arrayBuffer();
      const v = new DataView(data);
      const at = {};
      for (let i = 0; i < v.getUint16(4); i++) at[String.fromCharCode(...new Uint8Array(data, 12 + i * 16, 4))] = v.getUint32(20 + i * 16);
      const em = v.getUint16(at.head + 18);
      const wide = v.getUint16(at.hhea + 34);
      const widthOf = (g) => v.getUint16(at.hmtx + Math.min(g, wide - 1) * 4) * 1000 / em;
      const glyphs = new Map();
      for (let i = 0; i < v.getUint16(at.cmap + 2); i++) {
        const t = at.cmap + v.getUint32(at.cmap + 8 + i * 8);
        if (v.getUint16(t) !== 4) continue;
        const n = v.getUint16(t + 6);
        for (let k = 0; k < n; k += 2) {
          const last = v.getUint16(t + 14 + k);
          const first = v.getUint16(t + 16 + n + k);
          const delta = v.getUint16(t + 16 + n * 2 + k);
          const spot = t + 16 + n * 3 + k;
          const range = v.getUint16(spot);
          for (let c = first; c <= last && c < 0xffff; c++) {
            const g = range ? v.getUint16(spot + range + (c - first) * 2) : c;
            if (g || !range) glyphs.set(c, (g + delta) & 0xffff);
          }
        }
      }
      return { name, data: new Uint8Array(data), em, ascent: v.getInt16(at.hhea + 4), descent: v.getInt16(at.hhea + 6), box: [36, 38, 40, 42].map((o) => Math.round(v.getInt16(at.head + o) * 1000 / em)), glyphs, widthOf, used: new Map() };
    }));
    faces.forEach((f) => { f.used = new Map(); });
  }

  /* Everything drawn inside a laid-out page, in CSS pixels from its top left corner. */
  function collect(root) {
    const o = root.getBoundingClientRect();
    const place = (r) => ({ l: r.left - o.left, t: r.top - o.top, r: r.right - o.left, b: r.bottom - o.top });
    const fills = [];
    const lines = [];
    const solid = []; // must not be cut by a page break
    const walk = (n) => {
      const cs = getComputedStyle(n);
      if (cs.display === 'none') return;
      const box = place(n.getBoundingClientRect());
      const bg = rgbOf(cs.backgroundColor);
      if (bg.a > 0 && bg.r + bg.g + bg.b < 765) fills.push({ ...box, color: bg });
      const cell = n.nodeName === 'TD'; // cells share their borders, so each line is centered on the edge
      for (const [side, x] of [['Top', 0], ['Right', 1], ['Bottom', 0], ['Left', 1]]) {
        const w = parseFloat(cs[`border${side}Width`]);
        if (!w || cs[`border${side}Style`] === 'none') continue;
        const near = side === 'Top' || side === 'Left';
        const edge = { Top: box.t, Bottom: box.b, Left: box.l, Right: box.r }[side];
        const from = cell ? edge - w / 2 : near ? edge : edge - w;
        const reach = cell ? w / 2 : 0;
        lines.push({ ...(x ? { l: from, r: from + w, t: box.t - reach, b: box.b + reach } : { t: from, b: from + w, l: box.l - reach, r: box.r + reach }), color: rgbOf(cs[`border${side}Color`]) });
      }
      if (n.nodeName === 'IMG') {
        if (n.naturalWidth) solid.push({ ...box, kind: 'image', src: n.src, crop: crop(n, n.getBoundingClientRect()) });
        return;
      }
      for (const c of n.childNodes) {
        if (c.nodeType === 1) walk(c);
        else if (c.nodeType === 3) {
          const face = faces[(+cs.fontWeight >= 600 ? 2 : 0) + (cs.fontStyle === 'italic' ? 1 : 0)];
          const look = { kind: 'text', face, size: parseFloat(cs.fontSize), color: rgbOf(cs.color), line: !!n.closest('u') };
          const range = document.createRange();
          const put = (from, to) => {
            range.setStart(c, from);
            range.setEnd(c, to);
            const rects = [...range.getClientRects()].filter((r) => r.width);
            if (rects.length === 1) solid.push({ ...place(rects[0]), ...look, text: c.data.slice(from, to) });
            else if (rects.length > 1 && to - from > 1) for (let i = from; i < to;) { const step = c.data.codePointAt(i) > 0xffff ? 2 : 1; put(i, i + step); i += step; }
          };
          for (const m of c.data.matchAll(/\S+/g)) put(m.index, m.index + m[0].length);
        }
      }
    };
    walk(root);
    return { fills, lines, solid, height: root.scrollHeight };
  }

  /* pages: [{ node, side }]. layOut(node, side, fn) puts one on a hidden desk at its real width while fn runs. */
  async function pdf(pages, title, layOut) {
    await loadFaces();
    const objects = [];
    const add = (body, stream) => { objects.push({ body, stream }); return objects.length; };
    const packed = async (bytes, extra = '') => { const z = await squash(bytes, 'deflate'); return add(`<< ${extra} /Filter /FlateDecode /Length ${z.length} >>`, z); };
    const num = (n) => +n.toFixed(2);
    const tree = add('');
    const fontIds = faces.map(() => add(''));
    const sheets = [];
    const pictures = new Map();

    for (const { node, side } of pages) {
      const drawn = await layOut(node, side, (root) => collect(root));
      const [pageW, pageH] = side ? [792, 612] : [612, 792];
      const tall = (pageH - 72) / 0.75;
      for (let top = 0; top < Math.max(drawn.height - 2, 1);) {
        let end = top + tall;
        if (end < drawn.height - 2) {
          // Move the cut up until it goes through no words or pictures.
          for (let again = true; again;) {
            again = false;
            for (const s of drawn.solid) if (s.t < end - 0.5 && s.b > end + 0.5 && s.t > top + 20 && s.b - s.t < tall) { end = s.t - 1; again = true; }
          }
        }
        const last = end >= drawn.height - 2;
        const names = new Map();
        const out = [];
        const color = (c) => `${num(c.r / 255)} ${num(c.g / 255)} ${num(c.b / 255)} rg`;
        const X = (x) => num(36 + x * 0.75);
        const Y = (y) => num(pageH - 36 - (y - top) * 0.75);
        const inside = (s) => s.b > top + 0.1 && s.t < end - 0.1;
        for (const f of [...drawn.fills, ...drawn.lines].filter((s) => last ? s.b > top : inside(s))) {
          const t = Math.max(f.t, top - 2);
          const b = last ? f.b : Math.min(f.b, end);
          if (b > t) out.push(`${color(f.color)} ${X(f.l)} ${Y(b)} ${num((f.r - f.l) * 0.75)} ${num((b - t) * 0.75)} re f`);
        }
        const draw = (id, l, t, w, h) => { names.set(`I${id}`, id); out.push(`${num(w * 0.75)} 0 0 ${num(h * 0.75)} ${X(l)} ${Y(t + h)} cm /I${id} Do`); };
        for (const s of drawn.solid.filter((x) => x.t >= top - 1 && x.t < end - 0.5)) {
          if (s.kind === 'image') {
            if (!pictures.has(s.src)) {
              const j = await jpeg(s.src);
              pictures.set(s.src, add(`<< /Type /XObject /Subtype /Image /Width ${j.w} /Height ${j.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${j.bytes.length} >>`, j.bytes));
            }
            out.push(`q ${X(s.l)} ${Y(s.b)} ${num((s.r - s.l) * 0.75)} ${num((s.b - s.t) * 0.75)} re W n`);
            draw(pictures.get(s.src), s.l - s.crop.x, s.t - s.crop.y, s.crop.w, s.crop.h);
            out.push('Q');
            continue;
          }
          const { face } = s;
          // The font has no thirds, so those become 1⁄3. Anything else it lacks is drawn as a picture.
          const chars = [...s.text].flatMap((c) => (face.glyphs.has(c.codePointAt(0)) ? [c] : [...c.normalize('NFKD')]));
          if (!chars.every((c) => face.glyphs.has(c.codePointAt(0)))) {
            out.push('q');
            draw(await wordPicture(s, packed), s.l, s.t, s.r - s.l, s.b - s.t);
            out.push('Q');
            continue;
          }
          const ids = chars.map((c) => face.glyphs.get(c.codePointAt(0)));
          ids.forEach((g, i) => face.used.set(g, chars[i]));
          const natural = ids.reduce((sum, g) => sum + face.widthOf(g), 0) * s.size / 1000;
          const base = s.t + (s.b - s.t) * face.ascent / (face.ascent - face.descent);
          out.push(`BT ${color(s.color)} /F${faces.indexOf(face)} ${num(s.size * 0.75)} Tf ${num(natural ? (s.r - s.l) / natural * 100 : 100)} Tz ${X(s.l)} ${Y(base)} Td <${ids.map(hex).join('')}> Tj ET`);
          if (s.line) out.push(`${X(s.l)} ${Y(base + s.size * 0.14)} ${num((s.r - s.l) * 0.75)} ${num(s.size * 0.05)} re f`);
        }
        const content = await packed(utf8(out.join('\n')));
        sheets.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents ${content} 0 R /Resources << /Font << ${fontIds.map((id, i) => `/F${i} ${id} 0 R`).join(' ')} >> /XObject << ${[...names].map(([n, id]) => `/${n} ${id} 0 R`).join(' ')} >> >> >>`));
        top = end;
      }
    }

    objects[tree - 1].body = `<< /Type /Pages /Count ${sheets.length} /Kids [${sheets.map((id) => `${id} 0 R`).join(' ')}] >>`;
    for (const [i, f] of faces.entries()) {
      const name = `FiraSans-${['Regular', 'Italic', 'Bold', 'BoldItalic'][i]}`;
      const file = await packed(f.data, `/Length1 ${f.data.length}`);
      const k = (n) => Math.round(n * 1000 / f.em);
      const about = add(`<< /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [${f.box.join(' ')}] /ItalicAngle ${i % 2 ? -12 : 0} /Ascent ${k(f.ascent)} /Descent ${k(f.descent)} /CapHeight 689 /StemV ${i > 1 ? 140 : 80} /FontFile2 ${file} 0 R >>`);
      const inner = add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${about} 0 R /CIDToGIDMap /Identity /DW 500 /W [${[...f.used.keys()].map((g) => `${g} [${Math.round(f.widthOf(g))}]`).join(' ')}] >>`);
      // Lets people search and copy the words.
      const pairs = [...f.used].map(([g, c]) => `<${hex(g)}> <${[...c].map((x) => hex(x.charCodeAt(0))).join('')}>`);
      const blocks = [];
      for (let p = 0; p < pairs.length; p += 100) blocks.push(`${Math.min(100, pairs.length - p)} beginbfchar\n${pairs.slice(p, p + 100).join('\n')}\nendbfchar`);
      const words = await packed(utf8(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n${blocks.join('\n')}\nendcmap CMapName currentdict /CMap defineresource pop end end`));
      objects[fontIds[i] - 1].body = `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${inner} 0 R] /ToUnicode ${words} 0 R >>`;
    }
    const root = add(`<< /Type /Catalog /Pages ${tree} 0 R /ViewerPreferences << /DisplayDocTitle true >> >>`);
    const info = add(`<< /Title <FEFF${[...Array(title.length).keys()].map((i) => hex(title.charCodeAt(i))).join('')}> >>`);

    const parts = [];
    let size = 0;
    const write = (p) => { const b = typeof p === 'string' ? utf8(p) : p; parts.push(b); size += b.length; };
    write('%PDF-1.7\n');
    write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
    const spots = objects.map((o, i) => {
      const at = size;
      write(`${i + 1} 0 obj\n${o.body}`);
      if (o.stream) { write('\nstream\n'); write(o.stream); write('\nendstream'); }
      write('\nendobj\n');
      return at;
    });
    const table = size;
    write(`xref\n0 ${spots.length + 1}\n0000000000 65535 f \n${spots.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${spots.length + 1} /Root ${root} 0 R /Info ${info} 0 R >>\nstartxref\n${table}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });

    async function wordPicture(s, store) {
      const k = 4;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil((s.r - s.l) * k));
      c.height = Math.max(1, Math.ceil((s.b - s.t) * k));
      const g = c.getContext('2d');
      g.scale(k, k);
      g.font = `${s.face.name.slice(7) === 'italic' ? 'italic ' : ''}${s.face.name.slice(0, 3)} ${s.size}px Fira, sans-serif`;
      g.fillStyle = `rgb(${s.color.r} ${s.color.g} ${s.color.b})`;
      g.fillText(s.text, 0, (s.b - s.t) * s.face.ascent / (s.face.ascent - s.face.descent));
      const px = g.getImageData(0, 0, c.width, c.height).data;
      const ink = new Uint8Array(px.length / 4 * 3);
      const clear = new Uint8Array(px.length / 4);
      for (let i = 0; i < clear.length; i++) { ink.set(px.subarray(i * 4, i * 4 + 3), i * 3); clear[i] = px[i * 4 + 3]; }
      const size2 = `/Type /XObject /Subtype /Image /Width ${c.width} /Height ${c.height} /BitsPerComponent 8`;
      const mask = await store(clear, `${size2} /ColorSpace /DeviceGray`);
      return store(ink, `${size2} /ColorSpace /DeviceRGB /SMask ${mask} 0 R`);
    }
  }

  /* ---------- Word ---------- */

  const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  async function zip(files) {
    const parts = [];
    const list = [];
    let at = 0;
    for (const [name, raw] of files) {
      const label = utf8(name);
      const small = /\.jpe?g$/.test(name) ? raw : await squash(raw, 'deflate-raw');
      const head = (sig, extra) => {
        const v = new DataView(new ArrayBuffer(extra ? 46 : 30));
        let o = 0;
        const two = (n) => { v.setUint16(o, n, true); o += 2; };
        const four = (n) => { v.setUint32(o, n, true); o += 4; };
        four(sig); if (extra) two(20); two(20); two(0x0800); two(small === raw ? 0 : 8); two(0); two(0x21); four(crc32(raw)); four(small.length); four(raw.length); two(label.length); two(0);
        if (extra) { two(0); two(0); two(0); four(0); four(at); }
        return new Uint8Array(v.buffer);
      };
      list.push(head(0x02014b50, true), label);
      const h = head(0x04034b50);
      parts.push(h, label, small);
      at += h.length + label.length + small.length;
    }
    const size = list.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, at, true);
    return new Blob([...parts, ...list, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  // XML cannot hold most control characters at all.
  const esc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const DATA = 'urn:recipe-book:data';
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

  /* list: [{ recipe, sheet, side }], data: the saved book as JSON text. Words come from the page as drawn. */
  async function word(list, title, data, layOut) {
    const media = new Map();
    let drawings = 0;
    const tw = (px) => Math.round(px * 15);
    const hexOf = (c) => { const { r, g, b } = rgbOf(c); return [r, g, b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('').toUpperCase(); };

    const para = (content, { style = '', align = '', after = 0, section = '', keep = false } = {}) => `<w:p><w:pPr>${style && `<w:pStyle w:val="${style}"/>`}${keep ? '<w:keepNext/>' : ''}<w:spacing w:before="0" w:after="${after}"/>${align && `<w:jc w:val="${align}"/>`}${section}</w:pPr>${content}</w:p>`;
    /* The words of an element with their looks, split into lines. */
    const linesOf = (root) => {
      const out = [''];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c.nodeType === 1) { if (c.nodeName !== 'IMG') walk(c); continue; }
          if (c.nodeType !== 3 || !c.data) continue;
          const cs = getComputedStyle(n);
          const half = Math.max(8, Math.round(parseFloat(cs.fontSize) * 1.5));
          const color = hexOf(cs.color);
          const look = `<w:rPr>${+cs.fontWeight >= 600 ? '<w:b/>' : ''}${cs.fontStyle === 'italic' ? '<w:i/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${half}"/><w:szCs w:val="${half}"/>${n.closest('u') ? '<w:u w:val="single"/>' : ''}</w:rPr>`;
          c.data.split('\n').forEach((t, i) => {
            if (i) out.push('');
            if (t) out[out.length - 1] += `<w:r>${look}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
          });
        }
      };
      if (root) walk(root);
      return out;
    };
    const textOf = (root, how) => linesOf(root).map((l) => para(l, how)).join('');
    const image = async (img) => {
      if (!img?.naturalWidth) return '';
      if (!media.has(img.src)) media.set(img.src, { name: `image${media.size + 1}.jpeg`, ...(await jpeg(img.src)) });
      const m = media.get(img.src);
      const box = img.getBoundingClientRect();
      const c = crop(img, box);
      const size = `cx="${Math.round(box.width * 9525)}" cy="${Math.round(box.height * 9525)}"`;
      const cutX = Math.round(c.x / c.w * 100000);
      const cutY = Math.round(c.y / c.h * 100000);
      const id = ++drawings;
      return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:docPr id="${id}" name="Picture ${id}" descr="${esc(img.alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${m.name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId_${m.name.split('.')[0]}"/><a:srcRect l="${cutX}" t="${cutY}" r="${cutX}" b="${cutY}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    };
    const cell = (width, content, { span = 1, merge = '', fill = '', middle = false } = {}) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}${merge && `<w:vMerge w:val="${merge}"/>`}${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}${middle ? '<w:vAlign w:val="center"/>' : ''}</w:tcPr>${content}</w:tc>`;
    const table = (widths, rows, border, pad) => `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/>${border ? `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="${/^inside/.test(s) ? 10 : 16}" w:space="0" w:color="${border}"/>`).join('')}</w:tblBorders>` : ''}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="${pad[0]}" w:type="dxa"/><w:left w:w="${pad[1]}" w:type="dxa"/><w:bottom w:w="${pad[0]}" w:type="dxa"/><w:right w:w="${pad[1]}" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows.map((r) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${r}</w:tr>`).join('')}</w:tbl>`;
    const fillOf = (n) => { const c = rgbOf(getComputedStyle(n).backgroundColor); return c.a && c.r + c.g + c.b < 765 ? hexOf(getComputedStyle(n).backgroundColor) : ''; };
    const gap = (half) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${half * 10}" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>`;

    async function diagram(t) {
      // The drawn table, as a grid: which cell covers each square, and where the columns fall.
      const grid = [];
      const left = t.getBoundingClientRect().left;
      const edges = [0];
      [...t.rows].forEach((tr, y) => {
        grid[y] ??= [];
        for (const td of tr.cells) {
          let x = 0;
          while (grid[y][x]) x++;
          for (let dy = 0; dy < td.rowSpan; dy++) { grid[y + dy] ??= []; for (let dx = 0; dx < td.colSpan; dx++) grid[y + dy][x + dx] = { td, x, y }; }
          const r = td.getBoundingClientRect();
          edges[x + td.colSpan] = r.right - left;
          if (x) edges[x] = r.left - left;
        }
      });
      const widths = edges.slice(1).map((e, i) => Math.max(60, tw(e - edges[i])));
      const rows = [];
      for (let y = 0; y < t.rows.length; y++) {
        let xml = '';
        for (let x = 0; x < widths.length;) {
          const g = grid[y][x];
          if (!g) { xml += cell(widths[x], para('')); x++; continue; }
          const { td } = g;
          const width = widths.slice(x, x + td.colSpan).reduce((a, b) => a + b, 0);
          const first = g.y === y;
          const how = { align: td.classList.contains('ing') ? '' : 'center' };
          const pic = first && td.querySelector('img');
          xml += cell(width, first ? (pic ? para(await image(pic), how) : '') + textOf(td.querySelector('.txt'), how) : para(''), { span: td.colSpan, merge: td.rowSpan > 1 ? (first ? 'restart' : 'continue') : '', fill: fillOf(td), middle: true });
          x += td.colSpan;
        }
        rows.push(xml);
      }
      return table(widths, rows, hexOf(getComputedStyle(t).borderTopColor), [50, t.closest('.tight') ? 70 : 100]);
    }
    async function photos(box) {
      let xml = '';
      for (const f of box?.querySelectorAll('figure') ?? []) xml += para(await image(f.querySelector('img')), { keep: !!f.querySelector('figcaption') }) + (f.querySelector('figcaption') ? textOf(f.querySelector('figcaption'), { after: 120 }) : gap(12));
      return xml;
    }

    let body = '';
    for (const [n, { sheet, side }] of list.entries()) {
      const last = n === list.length - 1;
      const section = `<w:sectPr>${n ? '<w:type w:val="nextPage"/>' : ''}<w:pgSz ${side ? 'w:w="15840" w:h="12240" w:orient="landscape"' : 'w:w="12240" w:h="15840"'}/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>`;
      body += await layOut(sheet, side, async (root) => {
        const s = root.querySelector('.sheet');
        const line = hexOf(getComputedStyle(s.querySelector('.name')).borderTopColor);
        const whole = side ? 14400 : 10800;
        const facts = [...s.querySelectorAll('.fact')];
        const name = s.querySelector('.name');
        const share = facts.length ? facts.map((_, i) => Math.round(whole * (i + 1) / facts.length) - Math.round(whole * i / facts.length)) : [whole];
        let xml = table(share, [cell(whole, textOf(name.querySelector('h1'), { style: 'Heading1' }), { span: share.length, fill: fillOf(name) }),
          ...(facts.length ? [facts.map((f, i) => cell(share[i], textOf(f.querySelector('.label')) + textOf(f.querySelector('.value')), { fill: fillOf(f) })).join('')] : [])], line, [60, 120]) + gap(20);
        const blocks = [...s.querySelectorAll('.photos')];
        const aside = s.classList.contains('beside') && s.querySelector('.spread > .photos');
        for (const b of blocks) if (!b.closest('.spread')) xml += await photos(b);
        const t = s.querySelector('.diagram table');
        const notes = s.querySelector('.notes');
        const main = (t ? await diagram(t) + gap(20) : '') + (notes ? textOf(notes.querySelector('h2'), { keep: true }) + textOf(notes.querySelector('.body')) : '');
        if (aside) {
          const w = tw(t ? t.getBoundingClientRect().width : 600);
          xml += table([w + 280, whole - w - 280], [cell(w + 280, main + gap(2)) + cell(whole - w - 280, await photos(aside) + gap(2))], '', [0, 0]);
        } else {
          xml += main;
          for (const b of blocks) if (b.closest('.spread')) xml += await photos(b);
        }
        return xml + (last ? gap(2) + section : `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr>${section}</w:pPr></w:p>`);
      });
    }

    const doc = utf8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${body}</w:body></w:document>`);
    const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const rels = (items) => utf8(`${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`);
    const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
    return zip([
      ['[Content_Types].xml', utf8(`${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${main}.styles+xml"/><Override PartName="/word/settings.xml" ContentType="${main}.settings+xml"/><Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`)],
      ['_rels/.rels', utf8(`${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`)],
      ['docProps/core.xml', utf8(`${X}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`)],
      ['word/document.xml', doc],
      ['word/_rels/document.xml.rels', rels([['rId1', 'styles', 'styles.xml'], ['rId2', 'settings', 'settings.xml'], ['rId3', 'customXml', '../customXml/item1.xml'], ...[...media.values()].map((m) => [`rId_${m.name.split('.')[0]}`, 'image', `media/${m.name}`])])],
      ['word/styles.xml', utf8(`${X}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/></w:rPr></w:style></w:styles>`)],
      ['word/settings.xml', utf8(`${X}<w:settings ${NS}><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`)],
      ['customXml/item1.xml', utf8(`${X}<book xmlns="${DATA}" check="${crc32(doc)}">${esc(data)}</book>`)],
      ['customXml/itemProps1.xml', utf8(`${X}<ds:datastoreItem ds:itemID="{7C6E5B1A-3D2F-4B8E-9A41-52E0C7D1F3A6}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${DATA}"/></ds:schemaRefs></ds:datastoreItem>`)],
      ['customXml/_rels/item1.xml.rels', rels([['rId1', 'customXmlProps', 'itemProps1.xml']])],
      ...[...media.values()].map((m) => [`word/media/${m.name}`, m.bytes]),
    ]);
  }

  /* Takes the recipes back out of a Word file made here. Null for any other Word file. */
  async function saved(file) {
    const z = await Word.unzip(await file.arrayBuffer());
    for (const name of z.names.filter((n) => /^customXml\/item\d+\.xml$/.test(n))) {
      const xml = await z.xml(name);
      const root = xml?.documentElement;
      if (root?.namespaceURI !== DATA) continue;
      const doc = await z.blob('word/document.xml');
      return { text: root.textContent, edited: !doc || crc32(new Uint8Array(await doc.arrayBuffer())) !== +root.getAttribute('check') };
    }
    return null;
  }

  return { pdf, word, saved };
})();
