export class BoundedEventIdSet {
  private readonly values = new Map<string, true>();

  constructor(private readonly maxSize = 2048) {
    if (!Number.isInteger(maxSize) || maxSize <= 0) {
      throw new Error("maxSize must be a positive integer");
    }
  }

  get size(): number {
    return this.values.size;
  }

  has(eventId: string): boolean {
    return this.values.has(eventId);
  }

  add(eventId: string): void {
    const normalized = String(eventId || "").trim();
    if (!normalized || this.values.has(normalized)) return;
    this.values.set(normalized, true);
    while (this.values.size > this.maxSize) {
      const oldest = this.values.keys().next().value;
      if (oldest === undefined) break;
      this.values.delete(oldest);
    }
  }

  clear(): void {
    this.values.clear();
  }
}
