/*
 * The recipe diagram is a tree.
 *   ingredient: { id, text, img? }
 *   step:       { id, text, img?, kids: [...] }   (a step acts on everything inside it)
 * A recipe holds a list of top-level nodes. Nothing in this file touches the page.
 */
const Tree = (() => {
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const isStep = (n) => Array.isArray(n.kids);
  const leaves = (n) => (isStep(n) ? n.kids.flatMap(leaves) : [n]);
  const depth = (n) => (isStep(n) ? 1 + Math.max(0, ...n.kids.map(depth)) : 0);
  const walk = (items, fn) => items.forEach((n) => { fn(n); if (isStep(n)) walk(n.kids, fn); });

  /* Path of { kids, index, node } from the top level down to the node, or null. */
  function path(items, id) {
    for (let index = 0; index < items.length; index++) {
      const node = items[index];
      const here = { kids: items, index, node };
      if (node.id === id) return [here];
      if (isStep(node)) {
        const rest = path(node.kids, id);
        if (rest) return [here, ...rest];
      }
    }
    return null;
  }
  const find = (items, id) => path(items, id)?.at(-1).node ?? null;

  /* Turn the tree into table rows: one row per ingredient, with row and column spans. */
  function layout(items) {
    const rows = [];
    const put = (row, cell) => (rows[row] ??= []).push(cell);

    function fillGaps(kids, startRow, parentCol) {
      let row = startRow;
      let run = null;
      for (const kid of kids) {
        const d = depth(kid);
        const span = leaves(kid).length;
        if (d < parentCol - 1) {
          if (run && run.col === d + 1) run.rowspan += span;
          else {
            run = { blank: true, col: d + 1, colspan: parentCol - 1 - d, rowspan: span };
            put(row, run);
          }
        } else run = null;
        row += span;
      }
    }
    function place(node, row) {
      if (!isStep(node)) {
        put(row, { node, col: 0, colspan: 1, rowspan: 1 });
        return 1;
      }
      const col = depth(node);
      let span = 0;
      for (const kid of node.kids) span += place(kid, row + span);
      fillGaps(node.kids, row, col);
      put(row, { node, step: true, col, colspan: 1, rowspan: span });
      return span;
    }
    let row = 0;
    for (const n of items) row += place(n, row);
    fillGaps(items, 0, Math.max(0, ...items.map(depth)) + 1);
    rows.forEach((r) => r.sort((a, b) => a.col - b.col));
    return rows;
  }

  /* Which nodes a new step would act on, given ticked ingredient ids. */
  function plan(items, ticked) {
    const has = (n) => leaves(n).some((l) => ticked.has(l.id));
    const full = (n) => leaves(n).every((l) => ticked.has(l.id));
    let kids = items;
    const parents = [];
    for (;;) {
      const hit = kids.filter(has);
      if (!hit.length) return null;
      if (hit.length === 1 && isStep(hit[0]) && !full(hit[0])) {
        parents.push({ kids, node: hit[0] });
        kids = hit[0].kids;
        continue;
      }
      // Everything in the surrounding step is included, so the new step comes after it.
      let group = { kids, hit };
      while (parents.length && group.hit.length === group.kids.length) {
        const p = parents.pop();
        group = { kids: p.kids, hit: [p.node] };
      }
      return group;
    }
  }

  function join(items, ticked) {
    const group = plan(items, ticked);
    if (!group) return null;
    const step = { id: newId(), text: '', kids: group.hit };
    const at = group.kids.indexOf(group.hit[0]);
    const rest = group.kids.filter((n) => !group.hit.includes(n));
    rest.splice(at, 0, step);
    group.kids.splice(0, group.kids.length, ...rest);
    return step;
  }

  function wrap(items, id) {
    const { kids, index, node } = path(items, id).at(-1);
    const step = { id: newId(), text: '', kids: [node] };
    kids[index] = step;
    return step;
  }

  function wrapAll(items) {
    const step = { id: newId(), text: '', kids: items.slice() };
    items.splice(0, items.length, step);
    return step;
  }

  function prune(items) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (!isStep(items[i])) continue;
      prune(items[i].kids);
      if (!items[i].kids.length) items.splice(i, 1);
    }
  }

  /* Removing a step keeps its ingredients; removing an ingredient drops steps left empty. */
  function remove(items, id) {
    const { kids, index, node } = path(items, id).at(-1);
    kids.splice(index, 1, ...(isStep(node) ? node.kids : []));
    prune(items);
  }

  /* An ingredient plus any steps that act on it alone (butter + "melt") moves as one. */
  function unit(items, id) {
    const p = path(items, id);
    let i = p.length - 1;
    while (i > 0 && p[i].kids.length === 1) i--;
    return p.slice(0, i + 1);
  }

  function insertAfter(items, id, nodes) {
    const { kids, index } = unit(items, id).at(-1);
    kids.splice(index + 1, 0, ...nodes);
  }

  /* dir is -1 (up) or 1 (down). Ingredients can enter and leave steps; steps only swap places. */
  function move(items, id, dir) {
    const chain = unit(items, id);
    const { kids, index, node } = chain.at(-1);
    const next = kids[index + dir];
    const wholeStep = isStep(find(items, id));
    if (next) {
      kids.splice(index, 1);
      if (isStep(next) && !wholeStep) dir < 0 ? next.kids.push(node) : next.kids.unshift(node);
      else kids.splice(index + dir, 0, node);
      return true;
    }
    if (chain.length > 1 && !wholeStep) {
      const outer = chain.at(-2);
      kids.splice(index, 1);
      outer.kids.splice(outer.index + (dir < 0 ? 0 : 1), 0, node);
      return true;
    }
    return false;
  }

  /* ---- Steps can be put down in any order. They are lifted out first, leaving their contents behind. ---- */

  function lift(items, id) {
    const p = path(items, id);
    if (!p) return;
    const { kids, index, node } = p.at(-1);
    kids.splice(index, 1, ...node.kids);
  }

  /* Put a step just before or after another one, so it covers the same ingredients. */
  function putBeside(items, step, targetId, after) {
    lift(items, step.id);
    const { kids, index, node } = path(items, targetId).at(-1);
    if (after || !isStep(node)) kids[index] = { ...step, kids: [node] };
    else node.kids = [{ ...step, kids: node.kids }];
  }

  /*
   * Make a step cover these ingredients. Steps that already came after it stay after it.
   * Steps can't half overlap, so a partly covered step is included whole.
   */
  function cover(items, step, leafIds) {
    const want = new Set(leafIds);
    const later = new Set((path(items, step.id) ?? []).slice(0, -1).map((p) => p.node.id));
    lift(items, step.id);
    let kids = items;
    for (;;) {
      const hit = kids.filter((n) => leaves(n).some((l) => want.has(l.id)));
      if (!hit.length) return;
      const [only] = hit;
      if (hit.length === 1 && isStep(only) && (later.has(only.id) || !leaves(only).every((l) => want.has(l.id)))) { kids = only.kids; continue; }
      const at = kids.indexOf(only);
      const rest = kids.filter((n) => !hit.includes(n));
      rest.splice(at, 0, { ...step, kids: hit });
      kids.splice(0, kids.length, ...rest);
      return;
    }
  }

  /* The steps directly before and after this one, for the Earlier and Later buttons. */
  function neighbors(items, id) {
    const p = path(items, id);
    const before = p.at(-1).node.kids.filter(isStep).sort((a, b) => depth(b) - depth(a))[0];
    return { before: before ?? null, after: p.at(-2)?.node ?? null };
  }

  function drop(items, id, targetId, after) {
    const from = unit(items, id).at(-1);
    if (leaves(from.node).some((l) => l.id === targetId)) return false;
    const target = unit(items, targetId).at(-1).node;
    from.kids.splice(from.index, 1);
    const to = path(items, target.id).at(-1);
    to.kids.splice(to.index + (after ? 1 : 0), 0, from.node);
    return true;
  }

  return { newId, isStep, leaves, depth, walk, find, layout, plan, join, wrap, wrapAll, remove, insertAfter, move, drop, putBeside, cover, neighbors };
})();
