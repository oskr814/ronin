// What an outside service last answered, by key: what a page shows without
// waiting (`last`), and a read kept for `ttlMs` (`get`), which two requests
// at once share. A read that fails isn't kept, and what was there before stays.

interface Kept<T> {
  // What it was read with (a sealed credential): with another, it doesn't count.
  of: string;
  at: number;
  value: T;
}

export class Remembered<T> {
  private readonly kept = new Map<string, Kept<T>>();
  private readonly reading = new Map<string, { of: string; value: Promise<T> }>();

  constructor(private readonly ttlMs: number) {}

  // Whatever its age; null when it was never read, or with something else.
  last(key: string, of = ''): { value: T; at: number } | null {
    const had = this.kept.get(key);

    return had?.of === of ? { value: had.value, at: had.at } : null;
  }

  // `fresh`: read again, whatever is kept.
  async get(key: string, read: () => Promise<T>, { of = '', fresh = false }: { of?: string; fresh?: boolean } = {}): Promise<T> {
    const had = this.last(key, of);
    if (had && !fresh && Date.now() - had.at < this.ttlMs) return had.value;

    const going = this.reading.get(key);
    if (going?.of === of) return going.value;

    const mine = { of, value: read() };
    this.reading.set(key, mine);
    try {
      const value = await mine.value;
      // Forgotten, or read with something else, meanwhile: it doesn't count.
      if (this.reading.get(key) === mine) this.kept.set(key, { of, at: Date.now(), value });

      return value;
    } finally {
      if (this.reading.get(key) === mine) this.reading.delete(key);
    }
  }

  set(key: string, value: T, of = ''): void {
    this.reading.delete(key);
    this.kept.set(key, { of, at: Date.now(), value });
  }

  delete(key: string): void {
    this.reading.delete(key);
    this.kept.delete(key);
  }
}
