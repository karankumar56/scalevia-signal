import { z } from "zod";
import {
  connectorStateSchema,
  emailTypeSchema,
  isoDateTime,
  slugSchema,
  verificationStatusSchema,
} from "./enums";
import { evidencedFieldSchema } from "./evidence";

/**
 * Company identity. Fields that assert a business fact use `evidencedFieldSchema`;
 * fields that are structurally optional stay nullable with an explicit reason.
 */
export const businessLocationSchema = z.object({
  id: z.string().min(1),
  companyId: z.string().min(1),
  addressLine: z.string().max(500).nullable(),
  city: z.string().nullable(),
  region: z.string().nullable(),
  postalCode: z.string().nullable(),
  /** ISO-3166 alpha-2. Normalized everywhere; free-text country names are not stored. */
  country: z.string().length(2),
  isServiceArea: z.boolean().default(false),
  evidenceId: z.string().nullable(),
});

export type BusinessLocation = z.infer<typeof businessLocationSchema>;

export const businessContactSchema = z.object({
  id: z.string().min(1),
  companyId: z.string().min(1),
  email: evidencedFieldSchema(z.email()).nullable(),
  emailType: emailTypeSchema,
  phone: evidencedFieldSchema(z.string().min(6).max(24)).nullable(),
  /** Decision-maker detail only when publicly evidenced. No name is ever invented. */
  contactName: evidencedFieldSchema(z.string().min(1).max(200)).nullable(),
  position: z.string().max(200).nullable(),
  department: z.string().max(200).nullable(),
  publicProfileUrl: z.url().nullable(),
  contactFormUrl: z.url().nullable(),
  verificationStatus: verificationStatusSchema,
  verifiedAt: isoDateTime.nullable(),
  /** Which provider performed the last verification, or null if none did. */
  verifiedBy: z.string().nullable(),
});

export type BusinessContact = z.infer<typeof businessContactSchema>;

export const socialProfileSchema = z.object({
  id: z.string().min(1),
  companyId: z.string().min(1),
  platform: slugSchema,
  url: z.url(),
  handle: z.string().max(200).nullable(),
  /**
   * How this profile was legitimately obtained. "scraped" is not an accepted
   * value because the product must not bypass platform restrictions.
   */
  accessBasis: z.enum(["official_api", "authorized_connection", "licensed_provider", "public_page_link"]),
  observedAt: isoDateTime,
});

export type SocialProfile = z.infer<typeof socialProfileSchema>;

export const businessEntitySchema = z.object({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  workspaceId: z.string().min(1),
  displayName: z.string().min(1).max(300),
  /** Lowercased registrable domain. The primary identity anchor for dedup. */
  websiteDomain: z.string().nullable(),
  officialWebsiteUrl: z.url().nullable(),
  normalizedCompanyName: z.string().min(1),
  aliases: z.array(z.string().min(1)).default([]),
  industry: slugSchema.nullable(),
  subIndustry: slugSchema.nullable(),
  /** Custom niche terms the customer defined beyond the preset taxonomy. */
  customNicheTerms: z.array(z.string().min(1).max(120)).default([]),
  description: z.string().max(4000).nullable(),
  services: z.array(z.string().min(1).max(200)).default([]),
  products: z.array(z.string().min(1).max(200)).default([]),
  headcount: evidencedFieldSchema(z.number().int().nonnegative()).nullable(),
  locationCount: evidencedFieldSchema(z.number().int().nonnegative()).nullable(),
  parentId: z.string().nullable(),
  lastResearchedAt: isoDateTime.nullable(),
  lastVerifiedAt: isoDateTime.nullable(),
  /** Set when the newest evidence is older than the workspace refresh window. */
  potentiallyOutdated: z.boolean().default(false),
  connectorStateHint: connectorStateSchema.optional(),
});

export type BusinessEntity = z.infer<typeof businessEntitySchema>;
