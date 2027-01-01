/*
 * Turns a recipe page or pasted text into a recipe here. Most recipe sites describe each recipe in a hidden,
 * standard form (schema.org), which gives clean ingredients and steps. The diagram is a first draft worked out
 * from the wording, so the full instructions always go in the notes too.
 */
const Import = (() => {
  /* A browser may not read other websites directly, so these services fetch the page and pass it along. */
  const READERS = [
    (url) => [url],
    (url) => ['https://api.allorigins.win/raw?url=' + encodeURIComponent(url)],
    (url) => ['https://r.jina.ai/' + url, { headers: { 'X-Return-Format': 'html' } }],
  ];

  async function fromLink(url) {
    for (const reader of READERS) {
      const [address, options] = reader(url);
      try {
        const res = await fetch(address, { ...options, credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000) });
        if (!res.ok) continue;
        const found = fromHtml(await res.text(), url);
        if (found) return build(found);
      } catch (e) { console.info('Could not read through', new URL(address).host, e.message); }
    }
    return null;
  }

  const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const plain = (v) => {
    if (v == null || typeof v === 'object') return '';
    const html = String(v).replace(/<(br|\/p|\/li|\/div)\b[^>]*>/gi, '\n');
    return new DOMParser().parseFromString(html, 'text/html').body.textContent.replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim();
  };

  function findRecipe(data) {
    if (!data || typeof data !== 'object') return null;
    if (Array.isArray(data)) { for (const d of data) { const r = findRecipe(d); if (r) return r; } return null; }
    if (list(data['@type']).includes('Recipe') && data.recipeIngredient) return data;
    return findRecipe(data['@graph']) ?? findRecipe(data.mainEntity) ?? findRecipe(data.mainEntityOfPage);
  }
  const instructions = (v) => list(v).flatMap((s) => (typeof s === 'string' ? plain(s).split('\n')
    : s?.itemListElement ? instructions(s.itemListElement) : [plain(s?.text ?? s?.name).replace(/\n/g, ' ')])).map((s) => s.trim()).filter(Boolean);

  function duration(iso) {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(iso ?? '');
    if (!m) return '';
    const mins = (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0);
    const h = Math.floor(mins / 60);
    return [h && `${h} hour${h > 1 ? 's' : ''}`, mins % 60 && `${mins % 60} min`].filter(Boolean).join(' ');
  }

  const TIP_HEADING = /\b(make[- ]?ahead|stor(e|age|ing)|freez\w*|leftovers?|reheat\w*|substitut\w*|swaps|variations?|(recipe|cook'?s|chef'?s|expert|pro|top|baking|bakers?'?s?|helpful|cooking|key) (tips?|notes?)|tips (for|from|to)\b.*|tips (and|&) \w+)\b|^(tips?|notes?)$/i;
  const KEEPING = /make[- ]?ahead|stor(e|age|ing)|freez|leftover|reheat/i;
  const CLUTTER = /\b(subscribe|newsletter|affiliate|instagram|pinterest|facebook|tiktok|pin it|leave a (comment|review|rating)|star rating|click|sign up|shop|sponsored|nutrition(al)? (info|facts)|copyright|cookbook|check out|see (my|our) post|jump to|video|photo)\b|https?:|©/i;
  /* Make-ahead, storage and similar advice from the page around the recipe. Kept short so it fits on the card. */
  function pageTips(doc) {
    const away = 'nav, footer, header nav, aside, form, script, style, [id*="comment" i], [class*="comment" i], [class*="review" i], [class*="related" i], [class*="sidebar" i], [class*="newsletter" i]';
    const found = [];
    const add = (heading, parts) => {
      let room = 420;
      const lines = [];
      for (const s of parts.flatMap((p) => sentencesOf(p.replace(/\s+/g, ' ').trim()))) {
        if ((s.length < 12 && !/^(yes|no)\b/i.test(s)) || CLUTTER.test(s)) continue;
        if (s.length > room) break;
        room -= s.length;
        lines.push(s);
      }
      if (lines.length) found.push({ heading: heading.replace(/[:\s]+$/, ''), text: lines.join(' ') });
    };
    const textOf = (n) => (n.matches('p, li') ? [n] : n.querySelectorAll('p, li').length ? [...n.querySelectorAll('p, li')].filter((x) => !x.querySelector('p, li')) : [n]).map((x) => x.textContent);

    for (const s of doc.querySelectorAll('script[type*="ld+json"]')) {
      try {
        const walk = (d) => {
          if (Array.isArray(d)) return d.forEach(walk);
          if (!d || typeof d !== 'object') return;
          if (list(d['@type']).includes('Question') && TIP_HEADING.test(plain(d.name))) add(plain(d.name), [plain(list(d.acceptedAnswer)[0]?.text)]);
          [d['@graph'], d.mainEntity].forEach(walk);
        };
        walk(JSON.parse(s.textContent));
      } catch { /* not readable; the page text may still help */ }
    }
    const boxes = [...doc.querySelectorAll('[class*="recipe-notes" i], [class*="recipe_notes" i], [class*="recipes-notes" i], [class*="create-notes" i], [class*="recipe-tips" i]')].filter((n) => !n.closest(away) && !n.parentElement.closest('[class*="notes" i], [class*="recipe-tips" i]'));
    for (const b of boxes) for (const t of textOf(b)) {
      const named = /^\s*([^:.]{3,40}):\s+(.+)/s.exec(t);
      if (!/^\s*(recipe )?(notes?|tips?):?\s*$/i.test(t)) add(named ? named[1].trim() : '', [named ? named[2] : t]);
    }
    for (const h of doc.querySelectorAll('h2, h3, h4, h5, h6, p > strong:only-child, p > b:only-child')) {
      const title = h.textContent.replace(/\s+/g, ' ').trim();
      if (title.length > 70 || !TIP_HEADING.test(title) || h.closest(away) || boxes.some((b) => b.contains(h))) continue;
      const heading = /^H\d$/.test(h.nodeName);
      let at = heading ? h : h.parentElement;
      if (!heading && at.textContent.trim().length > title.length + 2) { add(title, [at.textContent.replace(title, '').replace(/^[:\s]+/, '')]); continue; }
      for (let up = 0; !at.nextElementSibling && at.parentElement && up < 2; up++) at = at.parentElement;
      const parts = [];
      for (let n = at.nextElementSibling; n && parts.length < 8; n = n.nextElementSibling) {
        if (/^H[1-6]$/.test(n.nodeName) || (!heading && n.querySelector(':scope > strong:only-child, :scope > b:only-child')) || n.querySelector('h1, h2, h3, h4')) break;
        if (!n.matches(away)) parts.push(...textOf(n));
      }
      add(title, parts);
    }
    // Keeping and making ahead come first. The same advice often appears twice on a page.
    const out = [];
    let room = 1300;
    for (const f of found.sort((a, b) => KEEPING.test(b.heading + b.text) - KEEPING.test(a.heading + a.text))) {
      const line = f.heading && !/^(recipe )?(notes?|tips?)$/i.test(f.heading) ? `${f.heading}${/[?!]$/.test(f.heading) ? '' : ':'} ${f.text}` : f.text;
      if (line.length > room || out.some((o) => bare(o).includes(bare(f.text).slice(0, 60)))) continue;
      room -= line.length;
      out.push(line);
    }
    return out;
  }

  function fromHtml(html, url) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    let r = null;
    for (const s of doc.querySelectorAll('script[type*="ld+json"]')) {
      try { r ??= findRecipe(JSON.parse(s.textContent)); } catch { /* some sites have broken blocks; try the next */ }
    }
    const tips = pageTips(doc);
    const site = doc.querySelector('meta[property="og:site_name"]')?.content || new URL(url).hostname.replace(/^www\./, '');
    if (r) {
      const makes = list(r.recipeYield).map(plain).sort((a, b) => b.length - a.length)[0] ?? '';
      return {
        title: plain(r.name), ingredients: list(r.recipeIngredient).map((i) => plain(i).replace(/\n/g, ' ')).filter(Boolean), steps: instructions(r.recipeInstructions),
        serves: /^\d+$/.test(makes) ? `${makes} servings` : makes, time: duration(r.totalTime) || duration(r.cookTime), from: plain(site),
        kind: [...list(r.recipeCategory), plain(r.name)].map(plain).join(' '), url, tips,
      };
    }
    const marked = (name) => [...doc.querySelectorAll(`[itemprop~="${name}"]`)].map((n) => n.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const ingredients = [...marked('recipeIngredient'), ...marked('ingredients')];
    if (!ingredients.length) return null;
    return { title: marked('name')[0] ?? doc.title, ingredients, steps: marked('recipeInstructions').flatMap((s) => s.split(/(?<=[.!])\s+/)), serves: marked('recipeYield')[0] ?? '', time: '', from: plain(site), kind: doc.title, url, tips };
  }

  /* Plain lines, pasted or from Word: uses the headings when there are some, otherwise the look of each line. */
  const AMOUNT = /^(\d|[¼½¾⅓⅔⅛⅜⅝⅞]|(an?|one|two|three|four|half) (\w+ )?(pinch|dash|handful|few|cups?|cans?|sticks?|pounds?|lbs?|teaspoons?|tablespoons?|packages?|box|jar|bunch|egg)|pinch|dash|salt\b|handful)/i;
  const START = /^(\w+ly )?(preheat|heat|melt|brown|saut[eé]|fry|toast|roast|bake|broil|grill|boil|simmer|steam|cook|reduce|whisk|beat|cream|whip|mix|stir|combine|blend|fold|knead|mash|toss|marinate|sprinkle|drizzle|pour|spread|layer|roll|shape|form|cut|chop|slice|drain|rinse|soak|chill|refrigerate|freeze|cool|let|cover|add|place|put|serve|remove|turn|in an?|using|when|bring|line|grease|season|top|garnish|transfer|divide|arrange|set|make|fill|brush|stuff|dissolve|sift|gradually|meanwhile)\b/i;
  function part(line) {
    const bare = line.replace(/[:\s]+$/, '');
    if (/^(the )?ingredients?( list| needed)?( ?\(.{0,20}\))?$|^(you('ll| will) need|what you need)$/i.test(bare)) return 'ingredients';
    if (/^(cooking |baking )?(instructions?|directions?|method|steps|procedure|preparation|to make|how to make.{0,40})$/i.test(bare)) return 'steps';
    if (/^((recipe|cook'?s|chef'?s|helpful) )?(notes?|tips?|variations?|substitutions?)$|^(to |how to )?(make[- ]ahead|stor(e|age|ing)|freez(e|ing)|reheat(ing)?|leftovers)( (and|&|instructions|tips|directions|ahead)\b.{0,20})?$/i.test(bare)) return 'notes';
    if (/^(nutrition.{0,20}|equipment|reviews?|comments?)$/i.test(bare)) return 'skip';
    return null;
  }
  function fact(line) {
    const m = /^(serves|servings|yields?|makes|total time|time|cook(?:ing)? time|recipe (?:by|from)|from the kitchen of|source|submitted by)\b[:\s]+(.{1,40})$/i.exec(line);
    return m && [/time/i.test(m[1]) ? 'time' : /recipe|kitchen|source|submitted/i.test(m[1]) ? 'from' : 'serves', m[2]];
  }
  /* keepAll is for her own document, where nothing should be lost. Copied web pages have clutter worth skipping. */
  function fromLines(lines, kind = '', keepAll = true) {
    const out = { title: '', ingredients: [], steps: [], extra: [], serves: '', time: '', from: '', kind: '', category: kind, url: '' };
    const headed = lines.some((l) => part(l) === 'ingredients');
    let now = 'top';
    for (const raw of lines) {
      const line = raw.replace(/^\s*[-*•▢☐·–]\s*/, '').trim();
      if (!line) continue;
      const heading = part(line);
      if (heading) { now = heading; if (heading === 'skip' && keepAll) { now = 'notes'; out.extra.push(line); } else if (heading === 'notes' && !/^\W*(notes?|tips?)\W*$/i.test(line)) out.extra.push(line.replace(/:?$/, ':')); continue; }
      if (!out.title && now === 'top' && !AMOUNT.test(line)) { out.title = line.slice(0, 120); continue; }
      const f = now !== 'notes' && now !== 'skip' && fact(line);
      if (f && !out[f[0]]) { out[f[0]] = f[1]; continue; }
      if (now === 'skip') continue;
      if (now === 'notes' || /^(notes?|tips?|variations?|storage|make[- ]ahead|to (store|freeze|reheat)|freezing|leftovers):\s/i.test(line)) { out.extra.push(line); continue; }
      const step = line.replace(/^(step\s*)?\d+\s*[.):]\s+/i, '').replace(/^step\s*\d+\s*/i, '');
      const sentence = line.length > 90 || step !== line || (START.test(line) && /[.!]$|\s\w+\s\w+\s\w+\s/.test(line));
      if (now === 'steps') { if (step) out.steps.push(step); continue; }
      if (now === 'top' && headed) { out.extra.push(line); continue; }
      if (AMOUNT.test(line) && !sentence) { out.ingredients.push(line); now = now === 'top' ? 'list' : now; continue; }
      if (now === 'top') { if (START.test(line)) out.steps.push(step); else out.extra.push(line); continue; }
      if (sentence || (now === 'list' && (line.length > 50 || /[.!]$/.test(line)))) { out.steps.push(step); now = 'after'; continue; }
      if (now === 'after') { out.steps.push(step); continue; }
      if (!/^(for (the )?.*|.*:)$/i.test(line)) out.ingredients.push(line);
      else if (keepAll) out.extra.push(line);
    }
    out.kind = out.title;
    return out.ingredients.length ? build(out) : null;
  }
  const fromText = (text) => fromLines(text.split(/\r?\n/), '', false);

  /* ---------- working out the diagram ---------- */

  const VERBS = new Set(('preheat heat melt brown sauté saute sear fry toast roast bake broil grill boil simmer steam poach cook braise reduce whisk beat cream whip mix stir combine blend '
    + 'fold knead mash toss marinate season sprinkle drizzle pour spread layer roll shape form cut chop slice dice mince grate peel drain rinse soak strain puree process pulse chill refrigerate freeze cool rest rise proof '
    + 'cover wrap brush top garnish fill stuff scoop drop divide transfer arrange place put add serve remove flip turn dissolve sift rub coat dip steep squeeze press crush thicken caramelize').split(' '));
  // Left out of a label when the sentence also says something more telling.
  const WEAK = new Set('add place put transfer remove cover serve pour top turn drop divide fill arrange peel chop slice cut mince grate rinse drain'.split(' '));
  // A step that only adds things is finished by whatever is done next.
  const ADDING = new Set(['add', 'place', 'put', 'pour', 'top', 'drop']);
  const TAKES_MORE = new Set([...ADDING, 'stir in', 'mix in', 'pour in', 'stir']);
  const STATES = /\b(golden brown|golden|browned|caramelized|tender|translucent|smooth|soft(?:ened)?|thick(?:ened)?|melted|bubbly|bubbling|crisp(?:y)?|combined|blended|fluffy|stiff|set|firm|doubled|coated|dissolved|fragrant|al dente|boiling|cooked through|crumbly|moist|clean|done)\b/i;
  const UNITS = [['tbsp', /^(tablespoons?|tbsp?s?|tbl)$/], ['tsp', /^(teaspoons?|tsps?)$/], ['cup', /^(cups?|c)$/], ['oz', /^(ounces?|oz)$/], ['lb', /^(pounds?|lbs?)$/], ['can', /^cans?$/], ['clove', /^cloves?$/]];
  const COMMON = new Set('the and for with into from about cup tablespoon teaspoon tbsp tb tsp ounce pound lb inch'.split(' '));
  const NOISE = new Set(('cup cups tablespoon tablespoons tbsp tbs teaspoon teaspoons tsp ounce ounces oz pound pounds lb lbs gram grams kg ml liter liters can cans package packages pkg stick sticks clove cloves pinch dash slice slices piece pieces '
    + 'large small medium fresh freshly ground chopped minced diced sliced grated shredded melted softened room temperature unsalted salted plus more for and the with or of to taste all-purpose all purpose extra virgin pure packed divided optional '
    + 'finely roughly coarsely thinly cold warm hot boiling whole dried kosher sea fine granulated light dark heavy low sodium free ripe cooked uncooked peeled beaten about into cut from each such your favorite quality good one two three four half quarter raw cooking inch thick').split(' '));
  const DRY = /\b(flour|baking|soda|salt|cocoa|cornstarch|cinnamon|nutmeg|spice|yeast|oats|powder)\b/i;
  const stem = (w) => w.replace(/(oes)$/, 'o').replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
  const wordsOf = (s) => (s.toLowerCase().match(/[a-zà-ÿ]{3,}/g) ?? []).map(stem);
  /* "2 Tbs butter" and "2 tablespoons butter" both give "2 tbsp". */
  const amountsIn = (s) => [...s.toLowerCase().replace(/(\d) *- *(\d)/g, '$1-$2').matchAll(/([\d/.-]+) ?([a-z]+)/g)].map(([, n, u]) => [n, UNITS.find(([, re]) => re.test(u))?.[0]]).filter(([, u]) => u).map((x) => x.join(' '));

  /* Drops the parts of a sentence that are not about what to do: asides, reasons, cookware and burner settings. */
  const plainly = (s) => s.replace(/\([^)]*\)/g, ' ').replace(/\b(stock ?pots?|dutch ovens?)\b/gi, 'pot')
    .replace(/\b(turn|reduce|increase|raise|lower|adjust|return)\b[^,;.]*?\b(heat|flame|burner)\b( to)?( (medium|low|high|a|simmer|or)\b(-(low|high))?)*/gi, ' ').replace(/\s+/g, ' ').trim();

  const COOKING = /^(cook|simmer|boil|brown|saut[eé]|fry|sear|melt|heat|toast|braise|poach|steam|caramelize|reduce|thicken|stir|whisk)$/;
  /* The burner setting a sentence asks for, such as "medium-low". */
  function burner(s) {
    const m = /\b(medium(?:[- ](?:high|low))?|high|low)(?:(?:[- ]to[- ]| or )(?:medium|high|low)(?:[- ](?:high|low))?)?[- ]heat\b/i.exec(s)
      ?? /\b(?:heat|flame|burner)\b[^,;.]{0,20}? to (?:a )?((?:medium|high|low)(?:[- ](?:high|low))?)\b/i.exec(s);
    return m ? m[1].toLowerCase().replace(' ', '-') : '';
  }
  const panSize = (s) => /\b(\d+ ?[x×] ?\d+)(?:[- ]?inch|[- ]?in\b|")?/i.exec(s)?.[1].replace(/ ?[x×] ?/, 'x') ?? '';
  /* How to tell it is done: "golden brown", "tender and translucent". */
  function doneness(s) {
    const t = [...s.matchAll(/\buntil\b([^.;]*)/gi)].map((m) => m[1]).join(' ');
    if (!t) return '';
    if (/\b(toothpick|tester|skewer)\b.*\bclean\b/i.test(t)) return 'toothpick is clean';
    if (/\bjuices?\b.*\bclear\b/i.test(t)) return 'juices run clear';
    return [...new Set([...t.matchAll(new RegExp(STATES, 'gi'))].map((m) => m[1].toLowerCase()))].slice(0, 2).join(' and ');
  }

  /* A label such as "bake 350°F 30 min until golden", or '' when the sentence has nothing to do in it. A burner
   * setting or pan size given before the step that uses it waits in later. */
  function short(sentence, later = {}) {
    later.heat = burner(sentence) || later.heat;
    later.pan = panSize(sentence) || later.pan;
    const s = plainly(sentence).replace(/^(to|for) [^,]*,\s*/i, '');
    const acts = s.toLowerCase().replace(/\b(until|trying|making sure|being careful|so that|stirring|without)\b.*?(?=,|;|\.|\bthen\b|$)/g, ' ');
    let verbs = [];
    for (const raw of acts.split(/[,;.!:]|\b(?:and|then|or)\b/)) {
      const words = raw.trim().replace(/^((once|when|after|meanwhile|next|now|finally|gently|carefully|gradually|slowly|quickly|immediately|continue to|allow to|let|it|them|well|lightly|thoroughly) ?)+/, '').split(/\s+/);
      let at = VERBS.has(words[0]) ? 0 : -1;
      if (at < 0 && /^(in|on|with|using|over|at|let|allow)$/.test(words[0]) || (at < 0 && /\blet\b/.test(raw))) at = words.findIndex((w, i) => i > 0 && VERBS.has(w));
      if (at < 0 || (at > 0 && words[at] === 'heat') || /^(brown (sugar|rice|butter|gravy)|cream (cheese|of)|roast beef|toast crumbs)/.test(words.slice(at).join(' '))) continue;
      const inside = ['in', 'into'].includes(words[at + 1]) && ['stir', 'fold', 'mix', 'beat', 'whisk', 'pour'].includes(words[at]);
      const v = words[at] === 'fold' || inside ? `${words[at]} in` : words[at];
      if (!verbs.includes(v)) verbs.push(v);
    }
    if (/\bbroiler\b/i.test(s)) verbs = ['broil'];
    const strong = verbs.filter((v) => !WEAK.has(v));
    if (/\boven\b/i.test(s) && (!strong.length || strong.every((v) => v === 'cook'))) verbs = ['bake'];
    else if (strong.length) verbs = strong;
    else if (verbs.length && /\b(on top of|over the top|on top)\b/i.test(s)) verbs = ['put on top'];
    if (!verbs.length || /^to \w+ /i.test(s)) return '';
    if (verbs.includes('add') && verbs.every((v) => WEAK.has(v))) verbs = ['add'];
    const temp = /(\d{3})\s*(?:°|º|degrees?)\s*(?:([fc])\b)?/i.exec(s);
    const time = /(\d+(?:\s*(?:to|-|–)\s*\d+)?(?:\s*1\/2)?)\s*(?:more |additional )?(minute|min|hour|hr|second|day)s?\b/i.exec(s);
    const extra = time && /hour/i.test(time[2]) && /hours?,? (?:and )?(\d+) ?min/i.exec(s);
    const state = doneness(s);
    const cooking = verbs.some((v) => COOKING.test(v)) && !verbs.includes('bake');
    const heat = cooking && later.heat && !(verbs.every((v) => /^(stir|whisk)$/.test(v)) && !burner(sentence)) ? later.heat : '';
    if (heat) later.heat = '';
    const pan = later.pan && verbs.some((v) => /^(bake|roast|spread|layer|press)$/.test(v)) ? later.pan : '';
    if (pan) later.pan = '';
    const lid = (cooking || verbs.includes('bake')) && (/\buncovered\b/i.test(s) ? 'uncovered' : /\bcover(ed)?\b/i.test(s) ? 'covered' : '');
    const often = cooking && /\bstirring (often|frequently|constantly|occasionally)\b/i.exec(s);
    const unit = time && ({ minute: 'min', hr: 'hour', second: 'sec' }[time[2].toLowerCase()] ?? time[2].toLowerCase());
    const many = time && /^(hour|day)$/.test(unit) && time[1] !== '1' ? 's' : '';
    return [verbs.slice(0, 2).join(', '), lid, heat && `on ${heat}`, temp && `${temp[1]}°${(temp[2] ?? 'F').toUpperCase()}`, time && `${time[1].replace(/\s*(-|–)\s*/, ' to ')} ${unit}${many}${extra ? ` ${extra[1]} min` : ''}`,
      time && /\b(each|per|both|on either) sides?\b/i.test(s) && 'each side', !time && /\bovernight\b/i.test(s) && 'overnight', pan && `in ${pan} pan`, state && `until ${state}`, often && `(stir ${often[1].toLowerCase()})`].filter(Boolean).join(' ');
  }

  const MOST_STEPS = 8; // what fits across a letter page
  const join = (a, b) => {
    const parts = [...new Set([...a.split(', '), ...b.split(', ')])];
    return (parts.length > 1 ? parts.filter((p) => p !== 'add') : parts).join(', ');
  };
  /* Too many steps in a row for a page: put the shortest neighbors in one box until it fits. */
  function squeeze(root) {
    while (Tree.depth(root) > MOST_STEPS) {
      let best = null;
      for (let n = root; n?.kids;) {
        const next = n.kids.filter((k) => k.kids).sort((a, b) => Tree.depth(b) - Tree.depth(a))[0];
        if (next) {
          const cost = join(next.text, n.text).length + (n.kids.length > 1 ? 14 : 0);
          if (!best || cost < best.cost) best = { cost, n, next };
        }
        n = next;
      }
      const { n, next } = best;
      n.text = join(next.text, n.text);
      n.kids.splice(n.kids.indexOf(next), 1, ...next.kids);
    }
  }

  /* Advice rather than a step: make-ahead, storage, swaps, what to do if something goes wrong. */
  const ADVICE = /\b(make[- ]ahead|ahead of time|(made|prepared?|assembled?|make|do this|baked) (\w+ ){0,6}(ahead|in advance)|days? (ahead|in advance)|the (day|night) before|leftovers?|up to \d+ (day|week|month)s?|for up to (a|one|two|three|four|five|six) |(will|can|should) keep|keeps (for|well|up)|airtight|reheat|thaw|freez(es|er)|(can|may) be (frozen|stored|refrigerated|substituted|replaced|doubled|halved)|substitut\w*|instead of|for a (\w+ )?(variation|twist|version))\b|^(note|tip|storage|make ahead|variation|optional)\b ?[:\-–]|^store\b/i;
  const sentencesOf = (s) => s.split(/(?<=[.!;])\s+(?=[A-Z(])/).map((x) => x.trim()).filter(Boolean);

  /* leaves: the ingredients as { id, text }. Returns { items, prep, tips }. */
  function diagram(leaves, steps, title = '') {
    const all = leaves.map((leaf) => ({
      leaf, used: false, amounts: amountsIn(leaf.text), every: new Set(wordsOf(leaf.text).filter((w) => !COMMON.has(w))),
      words: new Set(wordsOf(leaf.text.replace(/\(.*?\)/g, ' ').split(',')[0]).filter((w) => !NOISE.has(w) && !NOISE.has(w + 's'))),
    }));
    const prep = [];
    const tips = [];
    const later = {};
    const pots = []; // things being made separately: { node, words }
    let now = null;
    let apartNext = null; // "To make the sauce," starts something separate
    const make = (text, kids, words) => { now = { node: { id: Tree.newId(), text, kids }, words: new Set(words) }; pots.push(now); };

    const sentences = steps.flatMap((s) => s.split(/(?<=[.!;])\s+(?=[A-Z])/)).map((s) => s.trim()).filter((s) => s.length > 3);
    for (const full of sentences) {
      // Asides such as "(If the sauce is thin, simmer longer)" are advice too.
      const s = full.replace(/\(((?:if|you can|note|tip|optional)\b[^)]*)\)/gi, (_, aside) => { tips.push(aside[0].toUpperCase() + aside.slice(1).replace(/[.]?$/, '.')); return ' '; }).replace(/\s+([.,;])/g, '$1').trim();
      if (ADVICE.test(s)) { tips.push(s); continue; }
      const part = /^(?:to make|for) (?:the )?([^,:]{2,40})[,:]/i.exec(s);
      if (part) apartNext = wordsOf(part[1]);
      const does = s.replace(/^(to|for) [^,:]*[,:]\s*/i, '');
      if (!does) continue;
      if (/^(pre-?heat|heat (the |your )?oven|(lightly )?(grease|butter|flour|spray|line|oil)|position|adjust)\b/i.test(does) && /\b(oven|pan|pans|dish|tin|sheet|paper|rack|foil)\b/i.test(does)) {
        prep.push({ id: Tree.newId(), text: does[0].toUpperCase() + does.slice(1).replace(/[.;]$/, '') });
        continue;
      }
      const clear = plainly(s);
      const said = new Set(wordsOf(clear));
      const amounts = amountsIn(clear);
      const everything = /\b((remaining|all( of)?( the)?|rest of the) ingredients|everything)\b/i.test(s);
      const dry = /\bdry ingredients\b/i.test(s);
      // For each word, the ingredient that matches the sentence best: "swiss cheese" is not the parmesan.
      const fresh = new Set(all.filter((i) => !i.used && (everything || (dry && DRY.test(i.leaf.text)))));
      const score = (i) => [...i.every].filter((w) => said.has(w)).length + (i.amounts.some((a) => amounts.includes(a)) ? 1 : 0);
      for (const w of said) {
        const like = all.filter((i) => i.words.has(w));
        const top = Math.max(...like.map(score));
        const best = like.filter((i) => score(i) === top);
        const more = new RegExp(`\\b(rest of|remaining|other)\\b (?:\\w+ ){0,3}${w}`, 'i').test(clear);
        if (more || !best.some((i) => i.used)) (more ? like : best).filter((i) => !i.used).forEach((i) => fresh.add(i));
      }
      const added = [...fresh];
      // Advice about doneness or serving, with nothing new going in.
      if (!added.length && /^(if|serve|enjoy with|garnish)\b/i.test(s) && s.split(' ').length > 3 && !/^if (using|desired)/i.test(s)) { tips.push(s); continue; }
      let text = short(s, later);
      // "the rest of the cheese" tells her to hold some back earlier.
      const rest = /\b(?:rest of the|remaining) ((?:[a-z]+ ){0,2}?[a-z]+)/i.exec(clear);
      if (rest && text && !ADDING.has(text) && !/ingredients/i.test(rest[1])) {
        const w = wordsOf(rest[1]);
        if (all.some((i) => i.used && w.some((x) => i.words.has(x)))) text = text.replace(/^([^\d(]*?)(?= (?:on|until|covered|uncovered|in|\d)\b|$)/, `$1 rest of ${rest[1].toLowerCase()}`);
      }
      // A fresh pot of water means something else is about to be cooked on its own.
      if (!added.length && /\b(pot|pan|saucepan|kettle|bring)\b.*\bwater\b|\bwater to (a|the) boil\b/i.test(s)) { apartNext ??= []; continue; }
      if (!added.length && (!pots.length || !text || ADDING.has(text) || text === 'transfer' || text === 'serve')) continue;
      added.forEach((i) => { i.used = true; });
      const kids = added.map((i) => i.leaf);
      const words = added.flatMap((i) => [...i.words]);

      const apart = kids.length && (apartNext || (/\b(another|separate|second|medium|small|large)\b[^.]{0,20}\b(bowl|pan|pot|saucepan|skillet|jug)\b|\bmeanwhile\b/i.test(s) && !/\b(mixture|batter|dough)\b/i.test(s)));
      if (!pots.length || apart) {
        make(text || 'add', kids, [...words, ...(apartNext ?? []), ...(pots.length ? [] : wordsOf(title))]);
        if (apart) apartNext = null;
        continue;
      }
      // Which of the things being made is this about? Words that fit more than one do not help.
      let about = pots.filter((p) => [...said].some((w) => p.words.has(w) && !pots.some((q) => q !== p && q.words.has(w))));
      if (pots.length > 1 && about.length < 2 && /\b(mixture|together|combine|dry|wet|assemble|both)\b/i.test(s)) about = [...pots];
      if (about.length > 1) {
        about.forEach((p) => pots.splice(pots.indexOf(p), 1));
        make(text || 'add', [...about.map((p) => p.node), ...kids], [...about.flatMap((p) => [...p.words]), ...words]);
        continue;
      }
      now = about[0] ?? now;
      const last = now.node;
      words.forEach((w) => now.words.add(w));
      if (ADDING.has(last.text) || (kids.length && ADDING.has(text || 'add') && TAKES_MORE.has(last.text))) {
        last.kids.push(...kids);
        if (text && !(ADDING.has(text) && last.text !== 'add')) last.text = text;
      } else if (!kids.length && !/\d|until/.test(text) && last.text.length + text.length < 26) last.text = join(last.text, text);
      else now.node = { id: Tree.newId(), text: text || 'add', kids: [last, ...kids] };
    }
    const spare = all.filter((i) => !i.used).map((i) => i.leaf);
    const made = pots.map((p) => p.node);
    if (!made.length) return { items: spare, prep, tips };
    const root = made.length > 1 ? { id: Tree.newId(), text: 'combine', kids: made } : made[0];
    root.kids.push(...spare);
    squeeze(root);
    return { items: [root], prep, tips };
  }

  const KIND_WORDS = [['Drinks', /\b(drink|cocktail|smoothie|beverage|lemonade|latte|punch)/i], ['Desserts', /\b(dessert|cake|cookie|brownie|pie|pudding|candy|fudge|ice cream|frosting|tart|sweets)/i], ['Breads', /\b(bread|rolls?|muffin|biscuit|bagel|scone|loaf)/i],
    ['Soups & Salads', /\b(soup|stew|salad|chowder|chili|bisque)/i], ['Appetizers', /\b(appetizer|starter|snack|dip|hors)/i], ['Breakfast', /\b(breakfast|brunch|pancake|waffle|omelet|granola)/i], ['Sides', /\b(side|vegetable)/i],
    ['Entrees', /\b(main|entr[eé]e|dinner|lunch|chicken|beef|pork|fish|pasta|casserole|burger|taco|curry)/i]];

  /* Adds tips the notes do not already have. */
  const bare = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function addTips(notes, tips) {
    let out = notes;
    for (const t of tips) if (!bare(out).includes(bare(t.replace(/^[^:]{0,40}: /, '')))) out += (out ? '\n' : '') + t;
    return out;
  }
  const tidy = (t) => t.replace(/(\d)\s*[-–]\s*(\d)/g, '$1-$2').replace(/\(s\)/g, 's');
  function build(d) {
    const { items, prep, tips } = diagram(d.ingredients.map((t) => ({ id: Tree.newId(), text: tidy(t) })), d.steps, d.title);
    let n = 0;
    const method = d.steps.map((s) => (/^[^.]{0,40}:$/.test(s) ? s : `${++n}. ${s}`)).join('\n');
    return Store.clean({
      title: d.title, serves: tidy(d.serves), time: d.time, from: d.from, category: d.category || KIND_WORDS.find(([, re]) => re.test(d.kind))?.[0] || '',
      prep, items, notes: addTips((d.extra ?? []).join('\n'), [...(d.tips ?? []), ...tips]), original: [method, d.url && `From ${d.url}`].filter(Boolean).join('\n\n'),
    });
  }
  /* Works the diagram out again from the original instructions, keeping the ingredients as they are now. */
  function redraw(r) {
    const steps = r.original.split('\n').filter((l) => l.trim() && !/^From https?:/.test(l)).map((l) => l.replace(/^\d+\. /, ''));
    const { items, prep, tips } = diagram(r.items.flatMap(Tree.leaves), steps, r.title);
    Tree.walk(items, (n) => { if (!n.kids && !n.rich) n.text = tidy(n.text); });
    const has = new Set(r.prep.map((p) => p.text));
    const notes = addTips(r.notes, tips);
    const notesRich = r.notesRich && [...r.notesRich, [notes.slice(r.notes.length), '']];
    return { serves: tidy(r.serves), notes, ...(notesRich && { notesRich }), items, prep: [...r.prep, ...prep.filter((p) => !has.has(p.text))] };
  }

  return { fromLink, fromText, fromLines, fromHtml, build, redraw, part, fact, AMOUNT, START };
})();
