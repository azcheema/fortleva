/**
 * WHAT WAITS IS NAMED WHILE IT IS FEW, and one line with its number when it is more
 * (slices 156 and 158): "The client wants changes to “Menu”", or "7 files the client
 * wants changes to". Never the first few and nothing about the rest. The line with the
 * number leads to a page that shows which they are; a kind no page shows is named further
 * (`most`).
 */
export const NAMED_AT_MOST = 3;

export type NamedOrCounted<T> = {
  readonly count: number;
  /** Empty when there are more than a line each is worth: the count then stands alone. */
  readonly named: readonly T[];
};

export const namedUpTo = <T>(items: readonly T[], most = NAMED_AT_MOST): NamedOrCounted<T> => ({
  count: items.length,
  named: items.length > most ? [] : items,
});

/** The same off a table: `read` asks for one row more than is named, and only then is anything counted. */
export async function readNamed<T>(
  read: (take: number) => Promise<readonly T[]>,
  count: () => Promise<number>,
  most = NAMED_AT_MOST,
): Promise<NamedOrCounted<T>> {
  const rows = await read(most + 1);
  return rows.length > most ? { count: await count(), named: [] } : { count: rows.length, named: rows };
}

/** One line for each that is named, or the one for their number; none when there is nothing. */
export const linesOf = <T, L>(
  { count, named }: NamedOrCounted<T>,
  each: (item: T) => L,
  all: (count: number) => L,
): readonly L[] => (named.length > 0 ? named.map(each) : count > 0 ? [all(count)] : []);
