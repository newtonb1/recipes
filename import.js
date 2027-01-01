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

  function fromHtml(html, url) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    let r = null;
    for (const s of doc.querySelectorAll('script[type*="ld+json"]')) {
      try { r ??= findRecipe(JSON.parse(s.textContent)); } catch { /* some sites have broken blocks; try the next */ }
    }
    const site = doc.querySelector('meta[property="og:site_name"]')?.content || new URL(url).hostname.replace(/^www\./, '');
    if (r) {
      const makes = list(r.recipeYield).map(plain).sort((a, b) => b.length - a.length)[0] ?? '';
      return {
        title: plain(r.name), ingredients: list(r.recipeIngredient).map((i) => plain(i).replace(/\n/g, ' ')).filter(Boolean), steps: instructions(r.recipeInstructions),
        serves: /^\d+$/.test(makes) ? `${makes} servings` : makes, time: duration(r.totalTime) || duration(r.cookTime), from: plain(site),
        kind: [...list(r.recipeCategory), plain(r.name)].map(plain).join(' '), url,
      };
    }
    const marked = (name) => [...doc.querySelectorAll(`[itemprop~="${name}"]`)].map((n) => n.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const ingredients = [...marked('recipeIngredient'), ...marked('ingredients')];
    if (!ingredients.length) return null;
    return { title: marked('name')[0] ?? doc.title, ingredients, steps: marked('recipeInstructions').flatMap((s) => s.split(/(?<=[.!])\s+/)), serves: marked('recipeYield')[0] ?? '', time: '', from: plain(site), kind: doc.title, url };
  }

  /* Plain lines, pasted or from Word: uses the headings when there are some, otherwise the look of each line. */
  const AMOUNT = /^(\d|[¼½¾⅓⅔⅛⅜⅝⅞]|(an?|one|two|three|four|half) (\w+ )?(pinch|dash|handful|few|cups?|cans?|sticks?|pounds?|lbs?|teaspoons?|tablespoons?|packages?|box|jar|bunch|egg)|pinch|dash|salt\b|handful)/i;
  const START = /^(\w+ly )?(preheat|heat|melt|brown|saut[eé]|fry|toast|roast|bake|broil|grill|boil|simmer|steam|cook|reduce|whisk|beat|cream|whip|mix|stir|combine|blend|fold|knead|mash|toss|marinate|sprinkle|drizzle|pour|spread|layer|roll|shape|form|cut|chop|slice|drain|rinse|soak|chill|refrigerate|freeze|cool|let|cover|add|place|put|serve|remove|turn|in an?|using|when|bring|line|grease|season|top|garnish|transfer|divide|arrange|set|make|fill|brush|stuff|dissolve|sift|gradually|meanwhile)\b/i;
  function part(line) {
    const bare = line.replace(/[:\s]+$/, '');
    if (/^(the )?ingredients?( list| needed)?( ?\(.{0,20}\))?$|^(you('ll| will) need|what you need)$/i.test(bare)) return 'ingredients';
    if (/^(cooking |baking )?(instructions?|directions?|method|steps|procedure|preparation|to make|how to make.{0,40})$/i.test(bare)) return 'steps';
    if (/^(cook'?s )?(notes?|tips?|variations?)$/i.test(bare)) return 'notes';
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
      if (heading) { now = heading; if (heading === 'skip' && keepAll) { now = 'notes'; out.extra.push(line); } continue; }
      if (!out.title && now === 'top' && !AMOUNT.test(line)) { out.title = line.slice(0, 120); continue; }
      const f = now !== 'notes' && now !== 'skip' && fact(line);
      if (f && !out[f[0]]) { out[f[0]] = f[1]; continue; }
      if (now === 'skip') continue;
      if (now === 'notes' || /^(notes?|tips?|variations?):\s/i.test(line)) { out.extra.push(line); continue; }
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

  const VERBS = ('preheat heat melt brown sauté saute sear fry toast roast bake broil grill boil simmer steam poach cook braise reduce whisk beat cream whip mix stir combine blend '
    + 'fold knead mash toss marinate season sprinkle drizzle pour spread layer roll shape form cut chop slice dice mince grate peel drain rinse soak strain puree process pulse chill refrigerate freeze cool rest rise proof '
    + 'cover wrap brush top garnish fill stuff scoop drop divide transfer arrange place add serve remove flip turn dissolve sift rub coat dip steep squeeze').split(' ');
  const WEAK = new Set(['add', 'place', 'transfer', 'remove', 'cover', 'serve', 'pour', 'top', 'heat', 'turn', 'drop', 'form', 'process', 'cut', 'divide', 'cool', 'fill', 'reduce', 'season', 'cream', 'brown', 'rest']);
  const NOISE = new Set(('cup cups tablespoon tablespoons tbsp tbs teaspoon teaspoons tsp ounce ounces oz pound pounds lb lbs gram grams kg ml liter liters can cans package packages pkg stick sticks clove cloves pinch dash slice slices piece pieces '
    + 'large small medium fresh freshly ground chopped minced diced sliced grated shredded melted softened room temperature unsalted salted plus more for and the with or of to taste all-purpose all purpose extra virgin pure packed divided optional '
    + 'finely roughly coarsely thinly cold warm hot boiling whole dried kosher sea fine granulated light dark heavy low sodium free ripe cooked uncooked peeled beaten about into cut from each such your favorite quality good').split(' '));
  const DRY = /\b(flour|baking|soda|salt|cocoa|cornstarch|cinnamon|nutmeg|spice|yeast|oats|powder)\b/i;
  const stem = (w) => w.replace(/(oes)$/, 'o').replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
  const wordsOf = (s) => (s.toLowerCase().match(/[a-zà-ÿ]{3,}/g) ?? []).map(stem);

  function short(sentence) {
    const low = sentence.toLowerCase();
    const found = VERBS.map((v) => [low.search(new RegExp(`\\b${v}\\b`)), v]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    const strong = found.filter((v) => !WEAK.has(v));
    let verbs = (found.length && /^\W*\w+\W/.test(low) && low.startsWith(found[0]) && !strong.length ? found : strong.length ? strong : found).slice(0, 2);
    if (verbs[0] === 'fold') verbs = ['fold in'];
    const temp = /(\d{3})\s*(?:°|º|degrees?)\s*(f|c)?/i.exec(sentence);
    const time = /(\d+(?:\s*(?:to|-|–)\s*\d+)?(?:\s*1\/2)?)\s*(?:more |additional )?(minute|min|hour|hr|second|day)s?\b/i.exec(sentence);
    const until = !time && /\buntil ((?:\w+[ -]?){1,3})/i.exec(sentence);
    const unit = time && { minute: 'min', hr: 'hour', second: 'sec' }[time[2].toLowerCase()] || time?.[2].toLowerCase();
    const many = time && /^(hour|day)$/.test(unit) && !/^1$/.test(time[1]) ? 's' : '';
    const label = [verbs.join(', '), temp && `${temp[1]}°${(temp[2] ?? 'F').toUpperCase()}`, time && `${time[1].replace(/\s*(-|–)\s*/, ' to ')} ${unit}${many}`, !time && /overnight/.test(low) && 'overnight',
      until && until[1].trim().length < 22 && `until ${until[1].trim().toLowerCase().replace(/\s+(and|then|about|the|it|is|are|a)$/, '')}`].filter(Boolean).join(' ');
    return label || sentence.split(/\s+/).slice(0, 4).join(' ').replace(/[.,;:]$/, '');
  }

  function diagram(ingredients, steps) {
    const left = ingredients.map((text) => ({ leaf: { id: Tree.newId(), text }, words: new Set(wordsOf(text.replace(/\(.*?\)/g, ' ').split(',')[0]).filter((w) => !NOISE.has(w) && !NOISE.has(w + 's'))) }));
    const prep = [];
    const pots = []; // things being worked on separately, each one node
    const sentences = steps.flatMap((s) => s.split(/(?<=[.!;])\s+(?=[A-Z])/)).map((s) => s.trim()).filter((s) => s.length > 3 && !/^[^.]{0,40}:$/.test(s));
    let quiet = null; // the last step, when it added nothing new
    for (const s of sentences) {
      if (/^(pre-?heat|heat (the|your) oven|(lightly )?(grease|butter|flour|spray|line|oil)|position|adjust)\b/i.test(s) && /\b(oven|pan|pans|dish|tin|sheet|paper|rack|foil)\b/i.test(s)) { prep.push({ id: Tree.newId(), text: s.replace(/[.;]$/, '') }); continue; }
      const said = new Set(wordsOf(s));
      const rest = /\b((remaining|all( of)?( the)?|rest of the) ingredients|everything)\b/i.test(s);
      const dry = /\bdry ingredients\b/i.test(s);
      const used = left.filter((i) => rest || (dry && DRY.test(i.leaf.text)) || [...i.words].some((w) => said.has(w)));
      used.forEach((i) => left.splice(left.indexOf(i), 1));
      const fresh = used.map((i) => i.leaf);
      const apart = fresh.length && /\b(another|separate|second|medium|small|large)\b[^.]{0,20}\b(bowl|pan|pot|saucepan|skillet|jug)\b|\bmeanwhile\b/i.test(s) && !/\b(mixture|batter|dough)\b/i.test(s);
      if (!fresh.length && !pots.length) continue;
      const text = short(s);
      if (!pots.length || apart) { pots.push({ id: Tree.newId(), text, kids: fresh }); quiet = null; continue; }
      const join = pots.length > 1 && (!fresh.length || /\b(mixture|together|combine|into|batter|dough|dry|wet|add|pour|assemble)\b/i.test(s));
      const base = join ? pots.splice(0) : [pots.pop()];
      if (!fresh.length && !join && quiet === base[0] && quiet.text.length + text.length < 44) { if (!quiet.text.includes(text)) quiet.text += ', ' + text; pots.push(quiet); continue; }
      const node = { id: Tree.newId(), text, kids: [...base, ...fresh] };
      quiet = fresh.length ? null : node;
      pots.push(node);
    }
    const spare = left.map((i) => i.leaf);
    if (pots.length > 1) pots.splice(0, pots.length, { id: Tree.newId(), text: 'combine', kids: [...pots] });
    if (pots.length) pots[0].kids.push(...spare); else pots.push(...spare);
    return { items: pots, prep };
  }

  const KIND_WORDS = [['Drinks', /\b(drink|cocktail|smoothie|beverage|lemonade|latte|punch)/i], ['Desserts', /\b(dessert|cake|cookie|brownie|pie|pudding|candy|fudge|ice cream|frosting|tart|sweets)/i], ['Breads', /\b(bread|rolls?|muffin|biscuit|bagel|scone|loaf)/i],
    ['Soups & Salads', /\b(soup|stew|salad|chowder|chili|bisque)/i], ['Appetizers', /\b(appetizer|starter|snack|dip|hors)/i], ['Breakfast', /\b(breakfast|brunch|pancake|waffle|omelet|granola)/i], ['Sides', /\b(side|vegetable)/i],
    ['Entrees', /\b(main|entr[eé]e|dinner|lunch|chicken|beef|pork|fish|pasta|casserole|burger|taco|curry)/i]];

  function build(d) {
    const { items, prep } = diagram(d.ingredients, d.steps);
    let n = 0;
    const method = d.steps.map((s) => (/^[^.]{0,40}:$/.test(s) ? s : `${++n}. ${s}`)).join('\n');
    return Store.clean({
      title: d.title, serves: d.serves, time: d.time, from: d.from, category: d.category || KIND_WORDS.find(([, re]) => re.test(d.kind))?.[0] || '',
      prep, items, notes: [d.extra?.join('\n'), method, d.url && `From ${d.url}`].filter(Boolean).join('\n\n'),
    });
  }

  return { fromLink, fromText, fromLines, fromHtml, build, part, fact, AMOUNT, START };
})();
