/* Saves recipes and photos in this browser (IndexedDB), and reads and writes backup files. */
const Store = (() => {
  const images = new Map(); // id -> data URL, loaded as needed
  let db = null;

  const done = (req) => new Promise((ok, no) => {
    req.onsuccess = () => ok(req.result);
    req.onerror = () => no(req.error);
  });
  const table = (name, mode = 'readonly') => db.transaction(name, mode).objectStore(name);

  async function open() {
    const req = indexedDB.open('recipe-book', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('recipes', { keyPath: 'id' });
      req.result.createObjectStore('images', { keyPath: 'id' });
      req.result.createObjectStore('settings');
    };
    db = await done(req);
    navigator.storage?.persist?.().catch(() => {});
  }

  const all = () => done(table('recipes').getAll());
  const put = (r) => done(table('recipes', 'readwrite').put(r));
  const del = (id) => done(table('recipes', 'readwrite').delete(id));
  const get = (key) => done(table('settings').get(key));
  const set = (key, value) => done(table('settings', 'readwrite').put(value, key));

  async function addImage(data, id = Tree.newId()) {
    await done(table('images', 'readwrite').put({ id, data, at: Date.now() }));
    images.set(id, data);
    return id;
  }

  function imageIds(r) {
    const ids = r.photos.map((p) => p.img);
    Tree.walk(r.items, (n) => n.img && ids.push(n.img));
    return ids;
  }
  async function loadImages(r) {
    for (const id of imageIds(r)) {
      if (images.has(id)) continue;
      const rec = await done(table('images').get(id));
      if (rec) images.set(id, rec.data);
    }
  }

  /* Forget photos no recipe uses. Recent ones are left alone so Undo in another tab still works. */
  async function tidy(recipes) {
    const used = new Set(recipes.flatMap(imageIds));
    const ids = await done(table('images').getAllKeys());
    for (const id of ids) {
      if (used.has(id)) continue;
      const rec = await done(table('images').get(id));
      if (rec && Date.now() - rec.at > 864e5) await done(table('images', 'readwrite').delete(id));
    }
  }

  const str = (v, max = 20000) => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' ? String(v) : '');
  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const isImage = (v) => typeof v === 'string' && /^data:image\/(jpeg|png|webp|gif);base64,[a-z0-9+/=]+$/i.test(v);

  /* Backup files may be old, hand-edited or from someone else, so rebuild each recipe field by field. */
  function clean(r) {
    const seen = new Set();
    const uid = (v) => {
      let id = str(v, 80);
      if (!id || seen.has(id)) id = Tree.newId();
      seen.add(id);
      return id;
    };
    const node = (n) => {
      const out = { id: uid(n.id), text: str(n.text) };
      if (str(n.img)) out.img = str(n.img, 80);
      if (Array.isArray(n.kids)) {
        out.kids = list(n.kids).map(node);
        if (!out.kids.length) return null;
      }
      return out;
    };
    const fix = (items) => items.map((n) => {
      if (n?.kids) n.kids = fix(n.kids);
      return n?.kids && !n.kids.length ? null : n;
    }).filter(Boolean);
    const page = r.page ?? {};
    return {
      id: str(r.id, 80) || Tree.newId(),
      title: str(r.title), serves: str(r.serves), time: str(r.time), from: str(r.from), category: str(r.category),
      prep: list(r.prep).map((p) => ({ id: uid(p.id), text: str(p.text) })),
      items: fix(list(r.items).map(node)),
      notes: str(r.notes),
      photos: list(r.photos).filter((p) => str(p.img)).map((p) => ({
        id: uid(p.id), img: str(p.img, 80), caption: str(p.caption),
        size: ['small', 'medium', 'large'].includes(p.size) ? p.size : 'medium', top: !!p.top,
      })),
      page: { side: !!page.side, size: ['small', 'normal', 'large'].includes(page.size) ? page.size : 'normal', fit: page.fit !== false },
      updated: Number(r.updated) || 0,
    };
  }

  async function toFile(recipes, title) {
    const out = { app: 'recipe-book', version: 1, title, recipes, images: {} };
    for (const r of recipes) {
      await loadImages(r);
      for (const id of imageIds(r)) if (images.has(id)) out.images[id] = images.get(id);
    }
    return JSON.stringify(out, null, 1);
  }

  function parse(text) {
    const raw = JSON.parse(text);
    if (raw?.app !== 'recipe-book' || !Array.isArray(raw.recipes)) throw new Error('not a recipe book');
    const pics = Object.entries(raw.images ?? {}).filter(([, v]) => isImage(v));
    return { title: str(raw.title, 60), recipes: list(raw.recipes).map(clean), images: pics };
  }

  return { open, all, put, del, get, set, images, addImage, loadImages, tidy, clean, toFile, parse };
})();
