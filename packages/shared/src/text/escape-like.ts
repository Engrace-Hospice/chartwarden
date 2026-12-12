// packages/shared/src/text/escape-like.ts — make user text literal inside a LIKE / ILIKE pattern.
//
// `%` and `_` are wildcards and `\` is Postgres' default escape character, so each is prefixed with `\`.
// Wrap the result for a contains-match: `%${escapeLike(needle)}%`. Pass the pattern as a bind parameter (never splice it
// into SQL text); the default escape character then needs no `ESCAPE` clause.
export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (c) => `\\${c}`);
