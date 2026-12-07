export interface KeyedItem<T> {
  readonly key: string;
  readonly item: T;
  readonly index: number;
}

/**
 * Pairs each item with a React key built from its content plus how many earlier items carried the
 * same content, for read-only lists whose entries have no id (history timelines, ERA adjustments).
 * Keys stay unique when content repeats and never depend on the bare array index.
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
