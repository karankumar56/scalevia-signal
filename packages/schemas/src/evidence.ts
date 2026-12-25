import { z } from "zod";
import { confidenceSchema, dataStatusSchema, isoDateTime, slugSchema, sourceKindSchema } from "./enums";

/**
 * Every material business fact must be traceable. A field presented as verified
 * without an evidence row is the failure mode this schema exists to prevent.
 */
export const evidenceRecordSchema = z
  .object({
    id: z.string().min(1),
    url: z.url(),
    sourceName: z.string().min(1),
    sourceKind: sourceKindSchema,
    /** When the system retrieved it. Not the same as when it was published. */
    retrievedAt: isoDateTime,
    /** Null when the page carries no publication date - never backfilled with retrievedAt. */
    publishedAt: isoDateTime.nullable(),
    /** Verbatim supporting text, truncated. Not a paraphrase. */
    excerpt: z.string().min(1).max(4000),
    /** Which extracted field this evidence supports, e.g. "business_phone". */
    fieldName: slugSchema,
    dataStatus: dataStatusSchema,
    confidence: confidenceSchema,
    /** Source-imposed conditions surfaced to the user, e.g. "no-storage", "attribution-required". */
    restrictions: z.array(z.string()).default([]),
  })
  /** An excerpt that supports a fact cannot be empty after trimming. */
  .refine((evidence) => evidence.excerpt.trim().length > 0, {
    message: "excerpt must contain non-whitespace text",
  });

export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;

/**
 * A claimed value paired with what supports it. `confirmed` requires evidence by
 * construction, so an unevidenced field cannot be labelled as fact. Absence is
 * also enforced in both directions: a `not_found` field may not keep stale data.
 */
export const evidencedFieldSchema = <T extends z.ZodType>(value: T) => {
  const shape = z.object({
    value,
    dataStatus: dataStatusSchema,
    evidenceId: z.string().min(1).nullable(),
    confidence: confidenceSchema,
    observedAt: isoDateTime,
  });

  type Shape = {
    value: unknown;
    dataStatus: z.infer<typeof dataStatusSchema>;
    evidenceId: string | null;
  };

  // zod hides `value` behind its generic output mapping, so the refinements read
  // the validated object through an explicit view of the shape above.
  return shape
    .refine(
      (raw) => {
        const field = raw as Shape;
        return (
          field.dataStatus !== "confirmed" ||
          (field.evidenceId !== null && field.evidenceId.length > 0)
        );
      },
      { message: "a confirmed value requires an evidence reference" },
    )
    .refine(
      (raw) => {
        const field = raw as Shape;
        return field.dataStatus === "not_found" || field.dataStatus === "unknown"
          ? field.value === null || field.value === undefined
          : field.value !== null && field.value !== undefined;
      },
      {
        message:
          "not_found and unknown must carry an explicit null; a present value must be labelled confirmed, estimated or inferred",
      },
    );
};

export type Evidenced<T> = {
  value: T;
  dataStatus: z.infer<typeof dataStatusSchema>;
  evidenceId: string | null;
  confidence: number;
  observedAt: string;
};
