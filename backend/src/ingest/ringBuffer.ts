// Bounded lock-free SPSC-ish ring buffer used as the producer-side decoupling layer.
// Strategy: when full, *drop oldest* — we'd rather lose ancient signals than crash.
// Every drop increments a counter that is exposed via /metrics so SREs can see backpressure.

export class RingBuffer<T> {
  private buf: (T | undefined)[];
  private head = 0; // next write
  private tail = 0; // next read
  private _size = 0;
  private _dropped = 0;
  private _enqueued = 0;

  constructor(private readonly capacity: number) {
    if (capacity <= 0) throw new Error("capacity must be > 0");
    this.buf = new Array(capacity);
  }

  push(item: T): boolean {
    this._enqueued++;
    if (this._size === this.capacity) {
      // overwrite oldest — advance tail
      this.buf[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
      this.tail = this.head;
      this._dropped++;
      return false;
    }
    this.buf[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
    this._size++;
    return true;
  }

  pop(): T | undefined {
    if (this._size === 0) return undefined;
    const item = this.buf[this.tail];
    this.buf[this.tail] = undefined;
    this.tail = (this.tail + 1) % this.capacity;
    this._size--;
    return item;
  }

  drain(max: number): T[] {
    const n = Math.min(max, this._size);
    const out: T[] = new Array(n);
    for (let i = 0; i < n; i++) out[i] = this.pop()!;
    return out;
  }

  get size(): number { return this._size; }
  get dropped(): number { return this._dropped; }
  get enqueued(): number { return this._enqueued; }
  get utilization(): number { return this._size / this.capacity; }
}
