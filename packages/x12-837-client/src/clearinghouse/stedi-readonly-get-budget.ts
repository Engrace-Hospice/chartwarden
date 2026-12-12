/** Reserve request attempts before sending so a network error never restores the budget. */
export class StediReadOnlyGetBudget {
  readonly limit: number;
  #attempts = 0;

  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError("invalid GET request budget");
    this.limit = limit;
  }

  reserve(): number {
    if (this.#attempts >= this.limit) throw new Error("read-only GET request budget exhausted");
    this.#attempts += 1;
    return this.#attempts;
  }

  get attempts(): number {
    return this.#attempts;
  }
}
