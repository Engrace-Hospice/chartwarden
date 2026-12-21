export interface KeyedItem<T> {
  readonly key: string;
  readonly item: T;
  readonly index: number;
}

/**
 * Pairs each item with a React key built from its text plus how many earlier items carried the same
 * text, for read-only lists whose entries have no id (the lay-summary responses). Keys stay unique
 * when text repeats and never depend on the bare array index.
 */
export function keyedByText<T>(
  items: readonly T[],
  textOf: (item: T) => string,
): readonly KeyedItem<T>[] {
  const seen = new Map<string, number>();
  return items.map((item, index) => {
    const text = textOf(item);
    const occurrence = (seen.get(text) ?? 0) + 1;
    seen.set(text, occurrence);
    return { key: `${text}#${occurrence}`, item, index };
  });
}
