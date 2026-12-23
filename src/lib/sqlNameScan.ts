// Which column names does a set of SQL texts mention? Replaces one RegExp per column, which cost
// columns x query length and built patterns from workbook text. One Aho-Corasick automaton over the
// names runs once over each text, so the time is linear in the names plus the texts.
//
// What counts as a mention:
//  - case folds per UTF-16 unit through toUpperCase, as a RegExp with the i flag and without the u flag
//    does: a unit whose upper case is longer than one unit, or a non-ASCII unit whose upper case is
//    ASCII, stays as it is;
//  - the name must not be part of a longer word. Where the name starts with an ASCII word character
//    [A-Za-z0-9_], the character before it must not be one, and the same at its end. An end of the name
//    that is not a word character needs nothing next to it: `Sales ($)` is found in "Sales ($)".
//    The first version used \b at both ends, which asks for a word character next to such an end and
//    so missed every quoted name that ends in a bracket or a sign.
// Folding never moves a unit across the ASCII boundary, so word tests on folded units are the same.

export interface SqlNameScan {
  /** Names (as given) that at least one SQL text mentions as a whole word. */
  found: Set<string>;
  /** True when a ceiling was hit. Names beyond a ceiling are treated as not found. */
  limited: boolean;
}

/** Total characters of names fed to the automaton. */
export const MAX_SCAN_NAME_CHARS = 1_000_000;
/** Longest single name that is searched for. */
export const MAX_SCAN_NAME_LENGTH = 1_000;
// Walks along chains of names that end at the same place (a, aa, aaa, ...), per input character.
const CHAIN_STEPS_PER_CHAR = 64;
const CHAIN_STEPS_BASE = 1_000_000;

let foldTable: Uint16Array | null = null;
function folds(): Uint16Array {
  if (!foldTable) {
    const t = new Uint16Array(65536);
    for (let c = 0; c < 65536; c++) {
      const u = String.fromCharCode(c).toUpperCase();
      t[c] = u.length !== 1 || (c >= 128 && u.charCodeAt(0) < 128) ? c : u.charCodeAt(0);
    }
    foldTable = t;
  }
  return foldTable;
}

function isWordCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

export function namesFoundInSql(names: readonly string[], sqls: readonly string[]): SqlNameScan {
  const found = new Set<string>();
  let limited = false;
  const fold = folds();

  // Choose the names to search for, within the ceilings.
  const accepted: string[] = [];
  let totalChars = 0;
  let emptyName: string[] | null = null;
  for (const name of names) {
    if (name.length > MAX_SCAN_NAME_LENGTH || totalChars + name.length > MAX_SCAN_NAME_CHARS) {
      limited = true;
      continue;
    }
    if (name.length === 0) {
      (emptyName ??= []).push(name);
      continue;
    }
    totalChars += name.length;
    accepted.push(name);
  }

  // An empty name is a bare \b\b: true when the text holds any word character.
  if (emptyName) {
    for (const sql of sqls) {
      let hit = false;
      for (let i = 0; i < sql.length && !hit; i++) hit = isWordCode(sql.charCodeAt(i));
      if (hit) {
        found.add('');
        break;
      }
    }
  }
  if (accepted.length === 0) return { found, limited };

  // Trie in flat arrays. Edges live in one open-addressing table keyed by (node, unit).
  const maxNodes = totalChars + 1;
  let cap = 16;
  while (cap < maxNodes * 2) cap *= 2;
  const mask = cap - 1;
  const seed = (Math.random() * 0x7fffffff) | 0;
  const hNode = new Int32Array(cap);
  const hChar = new Uint16Array(cap);
  const hVal = new Int32Array(cap); // 0 is empty: the root is never a child
  const slot = (node: number, ch: number): number => {
    let h = (Math.imul(node ^ seed, 0x9e3779b1) ^ Math.imul(ch + 1, 0x85ebca6b)) >>> 0;
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d) >>> 0;
    let i = h & mask;
    while (hVal[i] !== 0 && (hNode[i] !== node || hChar[i] !== ch)) i = (i + 1) & mask;
    return i;
  };
  const child = (node: number, ch: number): number => hVal[slot(node, ch)];

  const parent = new Int32Array(maxNodes);
  const unit = new Uint16Array(maxNodes);
  const depth = new Int32Array(maxNodes);
  const firstWord = new Uint8Array(maxNodes);
  const terminal = new Uint8Array(maxNodes);
  const namesAt = new Map<number, string[]>();
  let nodes = 1;
  for (const name of accepted) {
    let cur = 0;
    for (let i = 0; i < name.length; i++) {
      const ch = fold[name.charCodeAt(i)];
      const s = slot(cur, ch);
      let nxt = hVal[s];
      if (nxt === 0) {
        nxt = nodes++;
        hNode[s] = cur;
        hChar[s] = ch;
        hVal[s] = nxt;
        parent[nxt] = cur;
        unit[nxt] = ch;
        depth[nxt] = depth[cur] + 1;
        firstWord[nxt] = i === 0 ? (isWordCode(ch) ? 1 : 0) : firstWord[cur];
      }
      cur = nxt;
    }
    terminal[cur] = 1;
    const list = namesAt.get(cur);
    if (list) list.push(name);
    else namesAt.set(cur, [name]);
  }

  // Failure links and the nearest shorter name that ends at the same place, shallow nodes first.
  const order = new Int32Array(nodes);
  {
    let maxDepth = 0;
    for (let v = 1; v < nodes; v++) if (depth[v] > maxDepth) maxDepth = depth[v];
    const start = new Int32Array(maxDepth + 2);
    for (let v = 1; v < nodes; v++) start[depth[v] + 1]++;
    for (let d = 1; d < start.length; d++) start[d] += start[d - 1];
    for (let v = 1; v < nodes; v++) order[start[depth[v]]++] = v;
  }
  const fail = new Int32Array(nodes);
  const dict = new Int32Array(nodes); // nearest proper suffix that is a name, or 0
  for (let k = 0; k < nodes - 1; k++) {
    const v = order[k];
    const p = parent[v];
    let f = 0;
    if (p !== 0) {
      f = fail[p];
      for (;;) {
        const c = child(f, unit[v]);
        if (c !== 0) {
          f = c;
          break;
        }
        if (f === 0) break;
        f = fail[f];
      }
    }
    fail[v] = f;
    dict[v] = terminal[f] ? f : dict[f];
  }

  // skip[n] is n while n is a name not yet found (or 0, the end of a chain). A found name points at the
  // next shorter name, and lookups compress the path, so a found name costs nothing when it comes up again.
  const skip = new Int32Array(nodes);
  let remaining = 0;
  for (let v = 1; v < nodes; v++) {
    if (terminal[v]) {
      skip[v] = v;
      remaining++;
    }
  }
  const resolve = (n: number): number => {
    let r = n;
    while (skip[r] !== r) r = skip[r];
    while (skip[n] !== n && skip[n] !== r) {
      const nx = skip[n];
      skip[n] = r;
      n = nx;
    }
    return r;
  };

  let textChars = 0;
  for (const s of sqls) textChars += s.length;
  let budget = CHAIN_STEPS_BASE + CHAIN_STEPS_PER_CHAR * (textChars + totalChars);

  scan: for (const sql of sqls) {
    const n = sql.length;
    let state = 0;
    for (let i = 0; i < n; i++) {
      const ch = fold[sql.charCodeAt(i)];
      for (;;) {
        const c = child(state, ch);
        if (c !== 0) {
          state = c;
          break;
        }
        if (state === 0) break;
        state = fail[state];
      }
      // Every name ending here ends in this same unit, so the right-hand test is one test:
      // a word character at the end of the name must not be followed by another one.
      const lastWord = isWordCode(ch);
      const nextWord = i + 1 < n && isWordCode(fold[sql.charCodeAt(i + 1)]);
      if (lastWord && nextWord) continue;
      let t = resolve(terminal[state] ? state : dict[state]);
      while (t !== 0) {
        if (--budget < 0) {
          limited = true;
          break scan;
        }
        const startAt = i + 1 - depth[t];
        const prevWord = startAt > 0 && isWordCode(fold[sql.charCodeAt(startAt - 1)]);
        if (!(prevWord && firstWord[t] === 1)) {
          for (const nm of namesAt.get(t)!) found.add(nm);
          skip[t] = dict[t];
          if (--remaining === 0) return { found, limited };
        }
        t = resolve(dict[t]);
      }
    }
  }
  return { found, limited };
}
