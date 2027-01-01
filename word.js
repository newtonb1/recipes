/*
 * Reads a Word document (.docx) in the browser and splits it into recipes. Nothing is sent anywhere.
 * A .docx is a zip of XML files, so this unzips it, reads the paragraphs in order, then looks for ingredient
 * lists. The likeliest title line above each list starts a recipe.
 */
const Word = (() => {
  async function unzip(buffer) {
    const view = new DataView(buffer);
    let end = buffer.byteLength - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error('not a zip file');
    const files = new Map();
    let at = view.getUint32(end + 16, true);
    for (let i = view.getUint16(end + 10, true); i > 0; i--) {
      const size = view.getUint32(at + 20, true);
      const nameLength = view.getUint16(at + 28, true);
      const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));
      files.set(name, { method: view.getUint16(at + 10, true), size, at: view.getUint32(at + 42, true) });
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return {
      names: [...files.keys()],
      async blob(name) {
        const f = files.get(name);
        if (!f) return null;
        const start = f.at + 30 + view.getUint16(f.at + 26, true) + view.getUint16(f.at + 28, true);
        const raw = new Blob([new Uint8Array(buffer, start, f.size)]);
        return f.method ? new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob() : raw;
      },
      async xml(name) {
        const b = await this.blob(name);
        return b && new DOMParser().parseFromString(await b.text(), 'application/xml');
      },
    };
  }

  const kids = (n, name) => (n ? [...n.children].filter((c) => c.localName === name) : []);
  const kid = (n, ...path) => path.reduce((x, name) => kids(x, name)[0], n);
  const attr = (n, name) => (n ? [...n.attributes].find((a) => a.localName === name)?.value : undefined);
  const on = (n) => !!n && !['0', 'false', 'none'].includes(attr(n, 'val'));

  /* Every line of the document: { text, level, bold, size, center, page, gap, item, images } */
  async function lines(zip) {
    const doc = await zip.xml('word/document.xml');
    if (!doc) throw new Error('no document inside');
    const styles = new Map();
    for (const s of (await zip.xml('word/styles.xml'))?.getElementsByTagNameNS('*', 'style') ?? []) {
      const name = attr(kid(s, 'name'), 'val') ?? '';
      const outline = attr(kid(s, 'pPr', 'outlineLvl'), 'val');
      const heading = /^heading (\d)/i.exec(name);
      styles.set(attr(s, 'styleId'), {
        level: heading ? +heading[1] : /^title$/i.test(name) ? 1 : outline !== undefined && +outline < 9 ? +outline + 1 : 0,
        toc: /^toc/i.test(name), bold: on(kid(s, 'rPr', 'b')), size: +attr(kid(s, 'rPr', 'sz'), 'val') || 0, num: kid(s, 'pPr', 'numPr'), base: attr(kid(s, 'basedOn'), 'val'),
      });
    }
    const style = (id, seen = 0) => {
      const s = styles.get(id);
      if (!s) return {};
      const b = seen < 9 ? style(s.base, seen + 1) : {};
      return { level: s.level || b.level, toc: s.toc || b.toc, bold: s.bold || b.bold, size: s.size || b.size, num: s.num ?? b.num };
    };
    const numbering = await zip.xml('word/numbering.xml');
    const numbered = (numPr) => {
      const id = attr(kid(numPr, 'numId'), 'val');
      if (!id || id === '0' || !numbering) return '';
      const num = [...numbering.getElementsByTagNameNS('*', 'num')].find((n) => attr(n, 'numId') === id);
      const abs = [...numbering.getElementsByTagNameNS('*', 'abstractNum')].find((n) => attr(n, 'abstractNumId') === attr(kid(num, 'abstractNumId'), 'val'));
      const lvl = kids(abs, 'lvl').find((l) => attr(l, 'ilvl') === (attr(kid(numPr, 'ilvl'), 'val') ?? '0'));
      return attr(kid(lvl, 'numFmt'), 'val') === 'bullet' ? 'bullet' : 'number';
    };
    const pictures = new Map([...(await zip.xml('word/_rels/document.xml.rels'))?.getElementsByTagNameNS('*', 'Relationship') ?? []]
      .filter((r) => /\/image$/.test(attr(r, 'Type')) && attr(r, 'TargetMode') !== 'External').map((r) => [attr(r, 'Id'), attr(r, 'Target').replace(/^\/?(word\/)?/, 'word/')]));

    const out = [];
    let page = false;
    let gap = false;
    const paragraph = (p) => {
      const pPr = kid(p, 'pPr');
      const st = style(attr(kid(pPr, 'pStyle'), 'val'));
      if (st.toc) return;
      if (on(kid(pPr, 'pageBreakBefore'))) page = true;
      const outline = attr(kid(pPr, 'outlineLvl'), 'val');
      const base = { level: outline !== undefined && +outline < 9 ? +outline + 1 : st.level || 0, center: attr(kid(pPr, 'jc'), 'val') === 'center', item: numbered(kid(pPr, 'numPr') ?? st.num) };
      let text = '';
      let images = [];
      let letters = 0;
      let boldLetters = 0;
      let size = 0;
      const boxes = [];
      const flush = () => {
        const clean = text.replace(/[^\S\n]+/g, ' ').trim();
        if (clean || images.length) {
          out.push({ ...base, text: clean, images, bold: letters > 0 && boldLetters / letters > 0.9, size: size || st.size || 0, page, gap });
          page = false;
          gap = false;
        } else gap = true;
        text = ''; images = []; letters = 0; boldLetters = 0; size = 0;
      };
      const visit = (n, run) => {
        switch (n.localName) {
          case 'pPr': case 'rPr': case 'Fallback': case 'del': case 'instrText': return;
          case 'txbxContent': boxes.push(n); return;
          case 'r': {
            const rPr = kid(n, 'rPr');
            const b = kid(rPr, 'b');
            run = { bold: b ? on(b) : st.bold, size: +attr(kid(rPr, 'sz'), 'val') || 0 };
            break;
          }
          case 't': {
            const t = n.textContent;
            text += t;
            letters += t.trim().length;
            if (run?.bold) boldLetters += t.trim().length;
            size = Math.max(size, run?.size ?? 0);
            return;
          }
          case 'tab': text += ' '; return;
          case 'noBreakHyphen': text += '-'; return;
          case 'br': case 'cr':
            if (attr(n, 'type') === 'page') { if (text.trim() || images.length) flush(); page = true; } else flush();
            return;
          case 'blip': { const f = pictures.get(attr(n, 'embed')); if (f) images.push(f); return; }
          case 'imagedata': { const f = pictures.get(attr(n, 'id')); if (f) images.push(f); return; }
        }
        for (const c of n.children) visit(c, run);
      };
      visit(p, null);
      flush();
      boxes.forEach(block);
    };
    const block = (root) => {
      for (const n of root.children) {
        if (n.localName === 'p') paragraph(n);
        else if (n.localName === 'tbl') kids(n, 'tr').forEach(row);
        else if (['sdt', 'sdtContent', 'ins', 'customXml', 'smartTag'].includes(n.localName)) block(n);
      }
    };
    const row = (tr) => {
      const cells = kids(tr, 'tc');
      const from = out.length;
      const counts = cells.map((c) => { const was = out.length; block(c); return out.length - was; });
      // A row of short single cells is one line, such as an amount beside its ingredient.
      const made = out.slice(from);
      if (cells.length > 1 && counts.every((c) => c <= 1) && made.length > 1 && made.every((l) => l.text.length < 60)) {
        out.splice(from, made.length, { ...made[0], text: made.map((l) => l.text).filter(Boolean).join(' '), images: made.flatMap((l) => l.images) });
      }
    };
    block(kid(doc.documentElement, 'body'));
    return out;
  }

  /* ---------- finding the recipes ---------- */

  function split(all) {
    const { part, AMOUNT, START, fact } = Import;
    const text = all.map((l) => l.text);
    const amount = (i) => i < all.length && AMOUNT.test(text[i]) && text[i].length < 90 && all[i].item !== 'number' && !/^\d+[.)]\s/.test(text[i]) && !/[a-z]{3}\. [A-Z]/.test(text[i]) && !fact(text[i]);
    const sub = (i) => /^(for )?(the )?[^.]{0,40}:$/i.test(text[i]) || /^for (the )?\w/i.test(text[i]);
    // Where each ingredient list begins.
    const blocks = [];
    for (let i = 0; i < all.length; i++) {
      const heading = part(text[i]) === 'ingredients';
      if (!heading && !(amount(i) && (amount(i + 1) || amount(i + 2)))) continue;
      const begin = i;
      if (heading) i++;
      let misses = 0;
      let last = i;
      for (; i < all.length && misses < 3; i++) {
        if (part(text[i]) && part(text[i]) !== 'ingredients') break;
        if (i > begin && (all[i].page || all[i].level) && !amount(i) && !sub(i) && part(text[i]) !== 'ingredients') break;
        if (i > begin && !amount(i) && !sub(i) && !part(text[i]) && (text[i].length > 60 || /[.!]$/.test(text[i]) || START.test(text[i]) || all[i].item === 'number' || (all[i].bold && !all[last].bold))) break;
        if (amount(i)) { last = i; misses = 0; } else misses++;
      }
      blocks.push({ begin, end: last });
      i = last;
    }

    const normal = all.map((l) => l.size).filter(Boolean).sort((a, b) => a - b)[Math.floor(all.filter((l) => l.size).length / 2)] ?? 0;
    // In a document with headings, recipe titles usually share one level; the book title and chapters sit above it.
    const levels = blocks.map((b, n) => {
      for (let i = b.begin - 1; i > (blocks[n - 1]?.end ?? -1); i--) if (all[i].level && !part(text[i]) && !sub(i)) return all[i].level;
      return 0;
    }).filter(Boolean);
    const usual = levels.sort((a, b) => levels.filter((x) => x === b).length - levels.filter((x) => x === a).length)[0];
    const score = (i, begin) => {
      const l = all[i];
      const t = l.text;
      if (!t || t.length > 90 || part(t) || fact(t) || amount(i) || l.item || /^(step )?\d+[.)]/i.test(t) || sub(i)) return -99;
      let s = 0;
      if (l.level) s += l.level === usual ? 8 : 3;
      if (l.page || i === 0) s += 4;
      if (l.bold) s += 3;
      if (l.size > normal) s += 3;
      if (l.center) s += 1;
      if (l.gap) s += 1;
      if (t === t.toUpperCase() && /[A-Z]{3}/.test(t)) s += 2;
      if (/[.!,;]$/.test(t)) s -= 5;
      if (t.split(' ').length > 9) s -= 3;
      if (kindOf(t) && t.split(' ').length < 4 && i + 1 < begin && score(i + 1, begin) > 0) s -= 8; // a chapter heading above the title
      return s - Math.min(3, (begin - i - 1) * 0.5);
    };
    const starts = [];
    let from = 0;
    for (const b of blocks) {
      let best = -1;
      let top = 0;
      for (let i = from; i < b.begin; i++) { const s = score(i, b.begin); if (s > top || (s === top && best >= 0)) { top = s; best = i; } }
      if (best >= 0 && (top >= 2 || !starts.length)) starts.push(best);
      else if (!starts.length) starts.push(b.begin);
      from = b.end + 1;
    }

    let kind = '';
    let seen = 0;
    return starts.map((start, n) => {
      const stop = starts[n + 1] ?? all.length;
      // Chapter headings such as "Desserts" sit before the title and file what follows.
      for (; seen < start; seen++) if (text[seen].split(' ').length < 4 && score(seen, seen + 1) >= 3 && kindOf(text[seen])) kind = kindOf(text[seen]);
      const mine = all.slice(start, stop);
      while (mine.length > 1 && kindOf(mine.at(-1).text) && mine.at(-1).text.split(' ').length < 4 && (mine.at(-1).level || mine.at(-1).page || mine.at(-1).bold)) mine.pop();
      return { kind, lines: mine };
    });
  }

  const KINDS = [['Appetizers', /^(appetizers?|starters?|snacks?|dips?( (and|&) \w+)?)$/i], ['Entrees', /^(entr[eé]es?|mains?|main (dish|course|meal)(es|s)?|dinners?|suppers?|lunch(es)?|meat|poultry|chicken|beef|pork|seafood|fish|pasta|casseroles?)$/i],
    ['Sides', /^(sides?|side dish(es)?|vegetables?|veggies)$/i], ['Soups & Salads', /^(soups?|salads?|soups? (and|&) (salads?|stews?)|stews?)$/i], ['Breads', /^(breads?|breads? (and|&) \w+|rolls|muffins)$/i], ['Breakfast', /^(breakfasts?|brunch)$/i],
    ['Desserts', /^(desserts?|cakes?|cookies?|pies?|sweets|candy|baking|cookies (and|&) \w+|cakes (and|&) \w+)$/i], ['Drinks', /^(drinks?|beverages?|cocktails?)$/i]];
  const kindOf = (t) => KINDS.find(([, re]) => re.test(t.replace(/[:\s]+$/, '').trim()))?.[0];

  const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
  /* Returns [{ recipe, images: [Blob], missed }] */
  async function read(file) {
    const zip = await unzip(await file.arrayBuffer());
    const found = [];
    for (const { kind, lines: mine } of split(await lines(zip))) {
      const recipe = Import.fromLines(mine.map((l) => (l.item === 'number' ? '1. ' : '') + l.text).filter(Boolean), kind);
      if (!recipe) continue;
      const images = [];
      let missed = 0;
      for (const name of new Set(mine.flatMap((l) => l.images))) {
        const type = TYPES[name.split('.').pop().toLowerCase()];
        const blob = type && await zip.blob(name);
        if (blob) images.push(new Blob([blob], { type })); else missed++;
      }
      found.push({ recipe, images, missed });
    }
    return found;
  }

  return { read, unzip };
})();
