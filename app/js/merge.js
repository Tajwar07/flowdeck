// Three-way merge of two copies of the Flowdeck state that both changed since
// a common base: what each side changed is kept, field by field.
//  - objects merge key by key (settings, a habit's daily log, a task's fields…)
//  - arrays of {id} merge item by item (tasks, events, steps, lists…)
//  - an item deleted on one side and untouched on the other stays deleted;
//    deleted on one side but edited on the other is kept
//  - when the very same value changed on both sides, this device (local) wins
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const idArray = a => Array.isArray(a) && a.every(x => isObj(x) && typeof x.id === 'string');
export const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function merge3way(base, local, remote) {
  if (same(local, remote)) return local;
  if (base !== undefined && same(local, base)) return remote;
  if (base !== undefined && same(remote, base)) return local;
  if (isObj(local) && isObj(remote)) return mergeObjects(isObj(base) ? base : {}, local, remote);
  if (idArray(local) && idArray(remote) && (base == null || idArray(base))) return mergeById(base || [], local, remote);
  return local;
}

function mergeObjects(b, l, r) {
  const out = {};
  for (const k of new Set([...Object.keys(r), ...Object.keys(l)])) {
    const inL = k in l, inR = k in r, inB = k in b;
    if (inL && inR) out[k] = merge3way(inB ? b[k] : undefined, l[k], r[k]);
    else if (inL) { if (!(inB && same(l[k], b[k]))) out[k] = l[k]; } // else: deleted remotely
    else if (!(inB && same(r[k], b[k]))) out[k] = r[k];            // else: deleted locally
  }
  return out;
}

function mergeById(base, local, remote) {
  const map = a => new Map(a.map(x => [x.id, x]));
  const B = map(base), L = map(local), R = map(remote);
  const out = [];
  for (const id of [...R.keys(), ...[...L.keys()].filter(k => !R.has(k))]) {
    const inL = L.has(id), inR = R.has(id), inB = B.has(id);
    if (inL && inR) out.push(merge3way(inB ? B.get(id) : undefined, L.get(id), R.get(id)));
    else if (inL) { if (!(inB && same(L.get(id), B.get(id)))) out.push(L.get(id)); }
    else if (!(inB && same(R.get(id), B.get(id)))) out.push(R.get(id));
  }
  return out;
}
