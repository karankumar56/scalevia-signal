/**
 * Explicit failure rather than implicit defaults. A research pipeline that
 * cannot distinguish "checked and absent" from "never checked" fabricates data.
 *
 * Each arm carries a single literal discriminant so narrowing is exact: with
 * union-valued discriminants TypeScript refuses to exclude an arm while the
 * value type is still generic, which is how `undefined` would leak into callers.
 */

export type DataStatus =
  | "confirmed"
  | "estimated"
  | "inferred"
  | "not_found"
  | "unknown";

export type Valued<T> =
  | { readonly status: "confirmed"; readonly value: T }
  | { readonly status: "estimated"; readonly value: T }
  | { readonly status: "inferred"; readonly value: T }
  | { readonly status: "not_found"; readonly value: undefined }
  | { readonly status: "unknown"; readonly value: undefined };

export const confirmed = <T>(value: T): Valued<T> => ({ status: "confirmed", value });
export const estimated = <T>(value: T): Valued<T> => ({ status: "estimated", value });
export const inferred = <T>(value: T): Valued<T> => ({ status: "inferred", value });
export const notFound = <T>(): Valued<T> => ({ status: "not_found", value: undefined });
export const unknownValue = <T>(): Valued<T> => ({ status: "unknown", value: undefined });

/** True when the research actually produced something. */
export const isEvidenced = <T>(
  field: Valued<T>,
): field is Extract<Valued<T>, { value: T }> => field.value !== undefined;

/** Maps a present value; absent and unknown pass through unchanged. */
export const mapValued = <T, U>(field: Valued<T>, fn: (value: T) => U): Valued<U> => {
  switch (field.status) {
    case "not_found":
      return notFound<U>();
    case "unknown":
      return unknownValue<U>();
    default:
      return { status: field.status, value: fn(field.value) };
  }
};

/**
 * Only `confirmed` may be presented as fact. Estimates and inferences must keep
 * their label all the way to the user interface.
 */
export const asFact = <T>(field: Valued<T>): T | undefined =>
  field.status === "confirmed" ? field.value : undefined;
