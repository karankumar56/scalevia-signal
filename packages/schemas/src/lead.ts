import { z } from "zod";
import { leadStatusSchema } from "./enums";

/**
 * What a client may ask the API to do with leads.
 *
 * These are the *request* shapes, not the stored row: `id`, the tenant pair and the decision columns are all
 * set by the server, and a contract that accepted them would be a contract under which a caller can claim to
 * be somebody else or file a lead in a workspace it was not granted.
 *
 * Both are `.strict()`, unlike the domain schemas elsewhere in this package. The difference is that those
 * describe records this product produces, while these describe a request somebody is making of it: an object
 * that strips unknown keys answers a caller's `origin`/`limit`/`addedByUserId` by quietly discarding the
 * intention behind it and returning something that looks like it was honoured. A refusal names the field, and
 * a caller learns that pagination is not implemented instead of receiving page one and being told nothing.
 */

/** A UUID, because every id column this product writes is a PostgreSQL `uuid`. */
const uuid = z.uuid();

/**
 * Adding one lead by hand.
 *
 * `entityId` names a company this workspace already holds. There is no `origin` field: a person typing a lead
 * into the product is the `manual` origin, and letting the caller pick `research` would create a row claiming a
 * campaign did work it never did — the fabrication rule applied to a single lead. The author is the verified
 * session, so it is absent here on purpose.
 */
export const createManualLeadSchema = z
  .object({
    entityId: uuid,
  })
  .strict();
export type CreateManualLeadInput = z.infer<typeof createManualLeadSchema>;

/**
 * Narrowing a lead list.
 *
 * Both are optional and both are exact: an unknown status string is a 422 rather than an empty page, because a
 * filter typo that quietly returns nothing reads to a user as "no leads match" and to a support agent as a bug
 * in the pipeline.
 */
export const leadListQuerySchema = z
  .object({
    status: leadStatusSchema.optional(),
    campaignId: uuid.optional(),
  })
  .strict();
export type LeadListQuery = z.infer<typeof leadListQuerySchema>;
