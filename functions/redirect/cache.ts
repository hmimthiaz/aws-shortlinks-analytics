export class TtlCache<T> {
  private readonly entries = new Map<string, { value: T; expiresAt: number }>()

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): { value: T; remainingMs: number } | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    const remainingMs = entry.expiresAt - this.now()
    if (remainingMs <= 0) {
      this.entries.delete(key)
      return undefined
    }
    return { value: entry.value, remainingMs }
  }

  set(key: string, value: T): void {
    if (this.entries.size >= this.maxEntries) this.entries.clear()
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs })
  }
}
