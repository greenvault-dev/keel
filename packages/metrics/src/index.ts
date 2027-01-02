// The root: counts. What is measured on a recorded conversation is ./conversation.

/** `k` of `n`: whole numbers with `0 <= k <= n`. `n: 0` is a valid count that has no percentage. */
export interface Rate {
  readonly k: number;
  readonly n: number;
  /** What `n` counts, in the project's own words. A rate says little without it. */
  readonly base?: string;
}
