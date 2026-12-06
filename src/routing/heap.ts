/**
 * Indexed binary min-heap over node ids 0..capacity-1, keyed by float64.
 * Each node is in the heap at most once; `push` on a node already in the heap
 * lowers its key (decrease-key). No per-node objects: everything lives in
 * typed arrays allocated once and reused across searches.
 */
export class NodeHeap {
  private readonly nodes: Int32Array;
  private readonly keys: Float64Array;
  /** Position of each node in the heap, or -1. */
  private readonly pos: Int32Array;
  private n = 0;

  constructor(capacity: number) {
    this.nodes = new Int32Array(capacity);
    this.keys = new Float64Array(capacity);
    this.pos = new Int32Array(capacity).fill(-1);
  }

  get size(): number {
    return this.n;
  }

  /** Smallest key; Infinity when empty. */
  peekKey(): number {
    return this.n > 0 ? this.keys[0] : Infinity;
  }

  clear(): void {
    for (let i = 0; i < this.n; i++) this.pos[this.nodes[i]] = -1;
    this.n = 0;
  }

  /** Inserts the node, or lowers its key if it is already queued with a larger one. */
  push(node: number, key: number): void {
    const p = this.pos[node];
    if (p >= 0) {
      if (key < this.keys[p]) this.up(p, node, key);
      return;
    }
    this.up(this.n++, node, key);
  }

  /** Removes and returns the node with the smallest key. Call only when size > 0. */
  pop(): number {
    const nodes = this.nodes;
    const top = nodes[0];
    this.pos[top] = -1;
    const last = --this.n;
    if (last > 0) this.down(0, nodes[last], this.keys[last]);
    return top;
  }

  private up(i: number, node: number, key: number): void {
    const nodes = this.nodes;
    const keys = this.keys;
    const pos = this.pos;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pk = keys[parent];
      if (pk <= key) break;
      const pn = nodes[parent];
      nodes[i] = pn;
      keys[i] = pk;
      pos[pn] = i;
      i = parent;
    }
    nodes[i] = node;
    keys[i] = key;
    pos[node] = i;
  }

  private down(i: number, node: number, key: number): void {
    const nodes = this.nodes;
    const keys = this.keys;
    const pos = this.pos;
    const n = this.n;
    const half = n >> 1;
    while (i < half) {
      let c = 2 * i + 1;
      let ck = keys[c];
      const r = c + 1;
      if (r < n && keys[r] < ck) {
        c = r;
        ck = keys[r];
      }
      if (ck >= key) break;
      const cn = nodes[c];
      nodes[i] = cn;
      keys[i] = ck;
      pos[cn] = i;
      i = c;
    }
    nodes[i] = node;
    keys[i] = key;
    pos[node] = i;
  }
}
