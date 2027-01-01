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

  /* A short label such as "bake 350°F 30 min", or '' when the sentence has nothing to do in it. */
  function short(sentence) {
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
    const state = !time && STATES.exec(/\buntil\b(.*)/i.exec(s)?.[1] ?? '');
    const unit = time && ({ minute: 'min', hr: 'hour', second: 'sec' }[time[2].toLowerCase()] ?? time[2].toLowerCase());
    const many = time && /^(hour|day)$/.test(unit) && time[1] !== '1' ? 's' : '';
    return [verbs.slice(0, 2).join(', '), temp && `${temp[1]}°${(temp[2] ?? 'F').toUpperCase()}`, time && `${time[1].replace(/\s*(-|–)\s*/, ' to ')} ${unit}${many}${extra ? ` ${extra[1]} min` : ''}`,
      time && /\b(each|per|both|on either) sides?\b/i.test(s) && 'each side', !time && /\bovernight\b/i.test(s) && 'overnight', state && `until ${state[1].toLowerCase()}`].filter(Boolean).join(' ');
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

  /* leaves: the ingredients as { id, text }. Returns { items, prep }. */
  function diagram(leaves, steps, title = '') {
    const all = leaves.map((leaf) => ({
      leaf, used: false, amounts: amountsIn(leaf.text), every: new Set(wordsOf(leaf.text).filter((w) => !COMMON.has(w))),
      words: new Set(wordsOf(leaf.text.replace(/\(.*?\)/g, ' ').split(',')[0]).filter((w) => !NOISE.has(w) && !NOISE.has(w + 's'))),
    }));
    const prep = [];
    const pots = []; // things being made separately: { node, words }
    let now = null;
    let apartNext = null; // "To make the sauce," starts something separate
    const make = (text, kids, words) => { now = { node: { id: Tree.newId(), text, kids }, words: new Set(words) }; pots.push(now); };

    const sentences = steps.flatMap((s) => s.split(/(?<=[.!;])\s+(?=[A-Z])/)).map((s) => s.trim()).filter((s) => s.length > 3);
    for (const s of sentences) {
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
      const text = short(s);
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
    if (!made.length) return { items: spare, prep };
    const root = made.length > 1 ? { id: Tree.newId(), text: 'combine', kids: made } : made[0];
    root.kids.push(...spare);
    squeeze(root);
    return { items: [root], prep };
  }

  const KIND_WORDS = [['Drinks', /\b(drink|cocktail|smoothie|beverage|lemonade|latte|punch)/i], ['Desserts', /\b(dessert|cake|cookie|brownie|pie|pudding|candy|fudge|ice cream|frosting|tart|sweets)/i], ['Breads', /\b(bread|rolls?|muffin|biscuit|bagel|scone|loaf)/i],
    ['Soups & Salads', /\b(soup|stew|salad|chowder|chili|bisque)/i], ['Appetizers', /\b(appetizer|starter|snack|dip|hors)/i], ['Breakfast', /\b(breakfast|brunch|pancake|waffle|omelet|granola)/i], ['Sides', /\b(side|vegetable)/i],
    ['Entrees', /\b(main|entr[eé]e|dinner|lunch|chicken|beef|pork|fish|pasta|casserole|burger|taco|curry)/i]];

  const tidy = (t) => t.replace(/(\d)\s*[-–]\s*(\d)/g, '$1-$2').replace(/\(s\)/g, 's');
  function build(d) {
    const { items, prep } = diagram(d.ingredients.map((t) => ({ id: Tree.newId(), text: tidy(t) })), d.steps, d.title);
    let n = 0;
    const method = d.steps.map((s) => (/^[^.]{0,40}:$/.test(s) ? s : `${++n}. ${s}`)).join('\n');
    return Store.clean({
      title: d.title, serves: tidy(d.serves), time: d.time, from: d.from, category: d.category || KIND_WORDS.find(([, re]) => re.test(d.kind))?.[0] || '',
      prep, items, notes: (d.extra ?? []).join('\n'), original: [method, d.url && `From ${d.url}`].filter(Boolean).join('\n\n'),
    });
  }
  /* Works the diagram out again from the original instructions, keeping the ingredients as they are now. */
  function redraw(r) {
    const steps = r.original.split('\n').filter((l) => l.trim() && !/^From https?:/.test(l)).map((l) => l.replace(/^\d+\. /, ''));
    const { items, prep } = diagram(r.items.flatMap(Tree.leaves), steps, r.title);
    Tree.walk(items, (n) => { if (!n.kids && !n.rich) n.text = tidy(n.text); });
    const has = new Set(r.prep.map((p) => p.text));
    return { serves: tidy(r.serves), items, prep: [...r.prep, ...prep.filter((p) => !has.has(p.text))] };
  }

  return { fromLink, fromText, fromLines, fromHtml, build, redraw, part, fact, AMOUNT, START };
})();
