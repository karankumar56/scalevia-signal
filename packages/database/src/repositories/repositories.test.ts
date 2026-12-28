import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asEvidenceId,
  asOrganizationId,
  asWorkspaceId,
  type EvidenceId,
  type TenantScope,
} from "@scalevia/shared";
import { applyMigrations, closeDatabase, createDatabase, type Database } from "../client";
import { DatabaseConstraintError, KNOWN_CONSTRAINT_NAMES } from "../constraint-errors";
import { TenantCommitRefusedError, withTenantSession, type TenantSession } from "../session";
import { databaseConfigured, loadEnvFile, warnWithoutDatabase } from "../test-support";
import {
  findCompany,
  findCompanyByDomainKey,
  findCompanyWithDomainEvidence,
  findEvidence,
  listContacts,
  recordCompany,
  recordContact,
  recordEvidence,
  type ContactClaim,
  type ContactKind,
  type DomainClaim,
  type NewCompany,
  type NewEvidence,
} from "./index";

/**
 * The write path Phase 1 is built on, exercised against the real database.
 *
 * `tenant-isolation.test.ts` proves the policies refuse a cross-tenant row, and `constraint-errors.test.ts`
 * proves a rejection is named. This file joins them: that the repository stores what it is handed, reads it
 * back with the types it claims, turns a refusal into a reason a caller can act on, and — the property that
 * is easiest to lose by accident — that a rejected write ends the session instead of quietly committing
 * nothing.
 */
loadEnvFile();
const enabled = databaseConfigured();
warnWithoutDatabase(
  "repositories",
  "the round-trip, classification and transaction consequences of the repository layer",
);

const runId = randomUUID().slice(0, 8);
let handle: Database;

const tenants = { orgR: "", wsR: "", orgS: "", wsS: "" };
const createdContacts: string[] = [];
const createdEntities: string[] = [];
const createdEvidence: string[] = [];
const createdWorkspaces: string[] = [];
const createdOrganizations: string[] = [];

const scopeR = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgR),
  workspaceId: asWorkspaceId(tenants.wsR),
});
const scopeS = (): TenantScope => ({
  organizationId: asOrganizationId(tenants.orgS),
  workspaceId: asWorkspaceId(tenants.wsS),
});

const evidenceFixture = (excerpt: string): NewEvidence => ({
  url: `https://${runId}.example.test/contact`,
  domain: `${runId}.example.test`,
  sourceName: "Repository fixture",
  sourceKind: "crawl",
  retrievedAt: new Date("2026-12-20T09:00:00.000Z"),
  excerpt,
  fieldName: "website",
  dataStatus: "confirmed",
  confidenceBps: 9000,
  publishedAt: new Date("2026-11-02T00:00:00.000Z"),
  restrictions: ["no-storage"],
  storagePermitted: false,
  expiresAt: new Date("2026-12-27T00:00:00.000Z"),
});

const store = async (session: TenantSession, excerpt: string): Promise<EvidenceId> => {
  const row = await recordEvidence(session, evidenceFixture(excerpt));
  createdEvidence.push(row.id);
  return row.id;
};

const company = (displayName: string, domain: DomainClaim, extra: Partial<NewCompany> = {}): NewCompany => ({
  displayName,
  normalizedName: displayName.toLowerCase(),
  domain,
  ...extra,
});

/** One specific violation at a time, so the reported field means what the test says it means. */
const blankDisplayName = (tag: string): NewCompany =>
  company("   ", { status: "unknown" }, { normalizedName: tag });

/** A row the caller built by bypassing the types, which is exactly what the constraints are for. */
const uncited = (displayName: string, domainKey: string): DomainClaim =>
  ({ status: "confirmed", websiteUrl: `https://${domainKey}`, domainKey }) as unknown as DomainClaim;

const namesStored = async (): Promise<readonly string[]> => {
  const { rows } = await handle.pool.query<{ display_name: string }>(
    "select display_name from business_entity where workspace_id = $1",
    [tenants.wsR],
  );
  return rows.map((row) => row.display_name);
};

/**
 * Runs one body and returns the refusal it raised.
 *
 * The error has to leave the session: a rejection caught inside the body aborts the transaction, and the
 * session layer then refuses to call that a commit. That is the behaviour under test, not an obstacle.
 */
const refusalFrom = async (
  body: (session: TenantSession) => Promise<unknown>,
  reason: string,
  field?: string,
  scope: TenantScope = scopeR(),
): Promise<DatabaseConstraintError> => {
  const caught = await withTenantSession(handle, scope, body).then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(caught instanceof DatabaseConstraintError)) {
    throw new Error(`expected a named refusal, got ${String(caught)}`);
  }
  expect(caught.reason).toBe(reason);
  if (field !== undefined) expect(caught.field).toBe(field);
  return caught;
};

describe.skipIf(!enabled)("the repository layer on the real database", { timeout: 20_000 }, () => {
  beforeAll(async () => {
    handle = createDatabase();
    await applyMigrations(handle);

    tenants.orgR = randomUUID();
    tenants.wsR = randomUUID();
    tenants.orgS = randomUUID();
    tenants.wsS = randomUUID();
    createdOrganizations.push(tenants.orgR, tenants.orgS);
    createdWorkspaces.push(tenants.wsR, tenants.wsS);

    await handle.pool.query(
      "insert into organization (id, name, slug) values ($1,$2,$3), ($4,$5,$6)",
      [
        tenants.orgR,
        `Repository Test R ${runId}`,
        `repo-r-${runId}`,
        tenants.orgS,
        `Repository Test S ${runId}`,
        `repo-s-${runId}`,
      ],
    );
    await handle.pool.query(
      "insert into workspace (id, organization_id, name, slug) values ($1,$2,$3,$4), ($5,$6,$7,$8)",
      [
        tenants.wsR, tenants.orgR, `Workspace R ${runId}`, `workspace-r-${runId}`,
        tenants.wsS, tenants.orgS, `Workspace S ${runId}`, `workspace-s-${runId}`,
      ],
    );
  });

  afterAll(async () => {
    if (handle === undefined) return;
    const client = await handle.pool.connect();
    try {
      await client.query("begin");
      await client.query("delete from business_contact where id = any($1::uuid[])", [createdContacts]);
      await client.query("delete from business_entity where id = any($1::uuid[])", [createdEntities]);
      await client.query("delete from evidence_record where id = any($1::uuid[])", [createdEvidence]);
      await client.query("delete from workspace where id = any($1::uuid[])", [createdWorkspaces]);
      await client.query("delete from organization where id = any($1::uuid[])", [createdOrganizations]);
      await client.query("commit");
    } finally {
      client.release();
      await closeDatabase(handle);
    }
  });

  describe("evidence", () => {
    it("stores every field it is given and reads it back with the same types", async () => {
      const written = await withTenantSession(handle, scopeR(), (session) =>
        recordEvidence(session, evidenceFixture(`Full round trip ${runId}`)),
      );
      createdEvidence.push(written.id);

      expect(written.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(written.retrievedAt).toBeInstanceOf(Date);
      expect(written.expiresAt).toBeInstanceOf(Date);
      expect(written.restrictions).toEqual(["no-storage"]);
      // The publication date stays separate from the retrieval date instead of being backfilled from it.
      expect(written.publishedAt?.toISOString()).toBe("2026-11-02T00:00:00.000Z");
      expect(written.storagePermitted).toBe(false);

      const readBack = await withTenantSession(handle, scopeR(), (session) => findEvidence(session, written.id));
      expect(readBack).toEqual(written);

      // Tenant columns are not arguments to the repository, so they can only have come from the session.
      const { rows } = await handle.pool.query<{ organization_id: string; workspace_id: string }>(
        "select organization_id, workspace_id from evidence_record where id = $1",
        [written.id],
      );
      expect(rows[0]).toEqual({ organization_id: tenants.orgR, workspace_id: tenants.wsR });
    });

    it("refuses a confidence outside basis points and names the field to fix", () =>
      refusalFrom(
        (session) => recordEvidence(session, { ...evidenceFixture("Too sure"), confidenceBps: 10_001 }),
        "evidence_confidence_out_of_range",
        "confidenceBps",
      ));

    it("refuses data the provider forbids keeping when no deletion date is set", () =>
      refusalFrom(
        (session) => {
          // Omitted rather than set to undefined, which the strict object types in this repository reject.
          const { expiresAt, ...withoutExpiry } = evidenceFixture(`Kept past its limit ${runId}`);
          void expiresAt;
          return recordEvidence(session, { ...withoutExpiry, storagePermitted: false });
        },
        "evidence_kept_without_deletion_date",
        "expiresAt",
      ));

    it("answers nothing for an evidence id belonging to another workspace", async () => {
      const foreign = await withTenantSession(handle, scopeS(), (session) => store(session, `Private to S ${runId}`));
      const seen = await withTenantSession(handle, scopeR(), (session) => findEvidence(session, foreign));
      expect(seen).toBeUndefined();
    });
  });

  describe("companies", () => {
    it("round-trips a company whose domain is confirmed by evidence in the same session", async () => {
      const result = await withTenantSession(handle, scopeR(), async (session) => {
        const evidence = await store(session, `Domain evidence ${runId}`);
        const parent = await recordCompany(session, company(`Parent Holdings ${runId}`, { status: "unknown" }));
        createdEntities.push(parent.id);
        const child = await recordCompany(
          session,
          company(
            `Acme Robotics ${runId}`,
            { status: "confirmed", websiteUrl: `https://acme-${runId}.test`, domainKey: `acme-${runId}.test`, evidenceId: evidence },
            {
              parentId: parent.id,
              country: "PK",
              aliases: ["Acme Rob", "ACME Robotics Pvt"],
              city: "Karachi",
              needsReview: true,
              lastVerifiedAt: new Date("2026-12-21T12:00:00.000Z"),
            },
          ),
        );
        createdEntities.push(child.id);
        return { child, evidence, parent, pair: await findCompanyWithDomainEvidence(session, child.id) };
      });

      const { child, evidence, parent, pair } = result;
      expect(child).toMatchObject({
        domainStatus: "confirmed",
        domainEvidenceId: evidence,
        aliases: ["Acme Rob", "ACME Robotics Pvt"],
        parentId: parent.id,
        country: "PK",
        city: "Karachi",
        needsReview: true,
      });
      expect(child.domainKey).toBe(`acme-${runId}.test`);
      expect(child.lastVerifiedAt?.toISOString()).toBe("2026-12-21T12:00:00.000Z");
      expect(child.firstSeenAt).toBeInstanceOf(Date);
      expect(child.createdAt).toBeInstanceOf(Date);

      // One session for both reads, so the citation cannot have expired between them.
      expect(pair?.company).toEqual(child);
      expect(pair?.evidence?.id).toBe(evidence);

      const readAgain = await withTenantSession(handle, scopeR(), (session) => findCompany(session, child.id));
      expect(readAgain).toEqual(child);
    });

    it("reads back a not_found domain with no value and no citation", async () => {
      const stored = await withTenantSession(handle, scopeR(), async (session) => {
        const row = await recordCompany(session, company(`No Website Ltd ${runId}`, { status: "not_found" }));
        createdEntities.push(row.id);
        return row;
      });
      expect(stored).toMatchObject({
        domainStatus: "not_found",
        websiteUrl: null,
        domainKey: null,
        domainEvidenceId: null,
        aliases: [],
        parentId: null,
        needsReview: false,
        lastVerifiedAt: null,
      });
    });

    it("stores an omitted list as empty instead of refusing the row", async () => {
      // The array columns are `notNull default '{}'`. Handing them an explicit NULL overrides that
      // default, which made every company without aliases and every piece of evidence without
      // provider restrictions fail to store at all.
      const stored = await withTenantSession(handle, scopeR(), async (session) => {
        const row = await recordCompany(session, company(`Sparse Company ${runId}`, { status: "unknown" }));
        createdEntities.push(row.id);
        const evidence = await recordEvidence(session, {
          url: `https://${runId}.example.test/plain`,
          domain: `${runId}.example.test`,
          sourceName: "No conditions stated",
          sourceKind: "crawl",
          retrievedAt: new Date("2026-12-19T08:00:00.000Z"),
          excerpt: "The page states no conditions on reuse.",
          fieldName: "company_size",
          dataStatus: "unknown",
          confidenceBps: 4000,
        });
        createdEvidence.push(evidence.id);
        return { row, evidence };
      });

      expect(stored.row.aliases).toEqual([]);
      expect(stored.evidence.restrictions).toEqual([]);
      expect(stored.evidence.publishedAt).toBeNull();
      expect(stored.evidence.storagePermitted).toBe(true);
    });

    it("refuses a confirmed domain that carries no citation", () =>
      refusalFrom(
        (session) => recordCompany(session, company(`Fabricated ${runId}`, uncited("x", `fabricated-${runId}.test`))),
        "confirmed_claim_needs_evidence",
        "domainEvidenceId",
      ));

    it("refuses a citation borrowed from another tenant's workspace", async () => {
      const foreignEvidence = await withTenantSession(handle, scopeS(), (session) =>
        store(session, `Evidence in S ${runId}`),
      );

      const problem = await refusalFrom(
        (session) =>
          recordCompany(
            session,
            company(`Borrowed ${runId}`, {
              status: "confirmed",
              websiteUrl: "https://borrowed.test",
              domainKey: `borrowed-${runId}.test`,
              evidenceId: foreignEvidence,
            }),
          ),
        "evidence_from_another_workspace",
        "domainEvidenceId",
      );
      // The composite key refuses it, not a policy coincidence: the name is the schema's own.
      expect(problem.constraint).toBe("business_entity_domain_evidence_fk");
    });

    it("ends the session on a duplicate domain, and the earlier insert in it is not stored", async () => {
      const domainKey = `dup-${runId}.test`;
      await refusalFrom(async (session) => {
        const evidence = await store(session, `Dup evidence ${runId}`);
        await recordCompany(
          session,
          company(`First To Claim ${runId}`, {
            status: "confirmed",
            websiteUrl: "https://dup.test",
            domainKey,
            evidenceId: evidence,
          }),
        );
        return recordCompany(session, company(`Second To Claim ${runId}`, { status: "estimated", domainKey }));
      }, "duplicate_domain_in_workspace", "domainKey");

      const { rows } = await handle.pool.query(
        "select id from business_entity where workspace_id = $1 and domain_key = $2",
        [tenants.wsR, domainKey],
      );
      // A rejected write aborts the whole transaction, so the company that looked successful is gone too.
      // That is why tolerating one refusal needs `session.attempt` rather than a `try`.
      expect(rows).toHaveLength(0);
    });

    it("finds the company already holding a domain so the pipeline can skip it", async () => {
      const domainKey = `taken-${runId}.test`;
      const existing = await withTenantSession(handle, scopeR(), async (session) => {
        const row = await recordCompany(session, company(`Domain Owner SA ${runId}`, { status: "estimated", domainKey }));
        createdEntities.push(row.id);
        return row;
      });

      const found = await withTenantSession(handle, scopeR(), (session) => findCompanyByDomainKey(session, domainKey));
      expect(found?.id).toBe(existing.id);

      const nobody = await withTenantSession(handle, scopeR(), (session) =>
        findCompanyByDomainKey(session, `unused-${runId}.test`),
      );
      expect(nobody).toBeUndefined();
    });

    it("answers nothing for a company belonging to another tenant", async () => {
      const foreign = await withTenantSession(handle, scopeS(), async (session) => {
        const row = await recordCompany(session, company(`Foreign Entity GmbH ${runId}`, { status: "unknown" }));
        createdEntities.push(row.id);
        return row.id;
      });

      const seen = await withTenantSession(handle, scopeR(), (session) => findCompany(session, foreign));
      expect(seen).toBeUndefined();
    });

    it("names the missing field when a required value arrives as null", () =>
      // A caller that skips its own validation still gets a field name rather than a 500.
      refusalFrom(
        (session) =>
          recordCompany(session, {
            displayName: null as unknown as string,
            normalizedName: `null-name-${runId}`,
            domain: { status: "unknown" },
          }),
        "required_field_missing",
        "displayName",
      ));

    it("refuses an inferred claim that carries a citation", () =>
      refusalFrom(
        (session) =>
          recordCompany(session, {
            displayName: `Guessed With Source ${runId}`,
            normalizedName: `guessed-${runId}`,
            // The type forbids this pairing; the cast is how the constraint gets tested at all.
            domain: {
              status: "inferred",
              domainKey: `guessed-${runId}.test`,
              evidenceId: asEvidenceId(randomUUID()),
            } as unknown as DomainClaim,
          }),
        "guessed_claim_carries_a_citation",
        "domainEvidenceId",
      ));
  });

  describe("contacts", () => {
    it("keeps a confirmed and an unverified channel apart on the same company", async () => {
      const contacts = await withTenantSession(handle, scopeR(), async (session) => {
        const row = await recordCompany(session, company(`Contactable Co ${runId}`, { status: "unknown" }));
        createdEntities.push(row.id);
        const evidenceId = await store(session, `Email shown on the site ${runId}`);

        const confirmed = await recordContact(session, {
          entityId: row.id,
          kind: "email",
          claim: { status: "confirmed", value: "ops@contactable.test", evidenceId },
        });
        createdContacts.push(confirmed.id);
        const inferred = await recordContact(session, {
          entityId: row.id,
          kind: "phone",
          claim: { status: "inferred", value: "+92-21-000-0000" },
        });
        createdContacts.push(inferred.id);
        const absent = await recordContact(session, { entityId: row.id, kind: "address", claim: { status: "not_found" } });
        createdContacts.push(absent.id);
        return listContacts(session, row.id);
      });

      expect(contacts.map((row) => row.kind)).toEqual(["address", "email", "phone"]);
      const email = contacts.find((row) => row.kind === "email");
      expect(email).toMatchObject({ dataStatus: "confirmed", value: "ops@contactable.test" });
      expect(email?.evidenceId).not.toBeNull();
      expect(contacts.find((row) => row.kind === "phone")).toMatchObject({
        dataStatus: "inferred",
        evidenceId: null,
      });
      expect(contacts.find((row) => row.kind === "address")).toMatchObject({
        dataStatus: "not_found",
        value: null,
      });
    });

    it("refuses a confirmed contact with no evidence behind it", async () => {
      const entityId = await withTenantSession(handle, scopeR(), async (session) => {
        const row = await recordCompany(session, company(`Uncited Contact Inc ${runId}`, { status: "unknown" }));
        createdEntities.push(row.id);
        return row.id;
      });

      await refusalFrom(
        (session) =>
          recordContact(session, {
            entityId,
            kind: "email",
            claim: { status: "confirmed", value: "nobody@uncited.test" } as unknown as ContactClaim,
          }),
        "confirmed_claim_needs_evidence",
        "evidenceId",
      );
    });

    it("refuses a channel kind the schema does not allow", async () => {
      const entityId = await withTenantSession(handle, scopeR(), async (session) => {
        const row = await recordCompany(session, company(`Fax Company ${runId}`, { status: "unknown" }));
        createdEntities.push(row.id);
        return row.id;
      });

      await refusalFrom(
        (session) => recordContact(session, { entityId, kind: "fax" as ContactKind, claim: { status: "unknown" } }),
        "contact_kind_not_allowed",
        "kind",
      );
    });
  });

  describe("one refusal inside a session", () => {
    it("undoes only the attempted unit of work and keeps the rest", async () => {
      const outcome = await withTenantSession(handle, scopeR(), async (session) => {
        const kept = await recordCompany(session, company(`Kept Across Refusal ${runId}`, { status: "unknown" }));
        createdEntities.push(kept.id);

        const refused = await session.attempt(async (inner) => {
          const alsoWritten = await recordCompany(inner, company(`Undone By Savepoint ${runId}`, { status: "unknown" }));
          return recordCompany(inner, blankDisplayName(`blank-${runId}`)).then(() => alsoWritten.id);
        });

        const retried = await session.attempt((inner) =>
          recordCompany(inner, company(`Succeeded Attempt ${runId}`, { status: "unknown" })),
        );
        if (retried.ok) createdEntities.push(retried.value.id);

        const missed = await findCompanyByDomainKey(session, `never-taken-${runId}.test`);
        return { refused, retried, missed, keptId: kept.id };
      });

      expect(outcome.refused.ok).toBe(false);
      if (!outcome.refused.ok) {
        expect(outcome.refused.error).toBeInstanceOf(DatabaseConstraintError);
        if (outcome.refused.error instanceof DatabaseConstraintError) {
          expect(outcome.refused.error.reason).toBe("company_name_blank");
        }
      }
      expect(outcome.retried.ok).toBe(true);
      expect(outcome.missed).toBeUndefined();

      const stored = await namesStored();
      expect(stored).toContain(`Kept Across Refusal ${runId}`);
      expect(stored).toContain(`Succeeded Attempt ${runId}`);
      // The company written inside the failed attempt is gone: the savepoint took exactly its work back.
      expect(stored).not.toContain(`Undone By Savepoint ${runId}`);
    });

    it("refuses to report success when a rejection was swallowed inside the body", async () => {
      const name = `Lost silently ${runId}`;
      const outcome = await withTenantSession(handle, scopeR(), async (session) => {
        await recordCompany(session, company(name, { status: "unknown" }));
        await recordCompany(session, blankDisplayName(`swallowed-${runId}`)).catch(() => "noted and ignored");
        return "the body returned normally";
      }).then(
        () => "committed",
        (error: unknown) => error,
      );

      // Without the commit-tag check this resolves, and the caller believes a company was stored.
      expect(outcome).toBeInstanceOf(TenantCommitRefusedError);
      expect(await namesStored()).not.toContain(name);
    });
  });

  describe("keeping the classification in step with the schema", () => {
    it("names every check constraint on the tables this layer writes", async () => {
      const { rows } = await handle.pool.query<{ conname: string }>(
        `select c.conname from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname in ('evidence_record', 'business_entity', 'business_contact')
            and c.contype = 'c'
          order by c.conname`,
      );
      // A migration that adds a rule nobody classified would otherwise surface as a 500.
      expect(rows.length).toBeGreaterThan(10);
      for (const row of rows) expect(KNOWN_CONSTRAINT_NAMES).toContain(row.conname);
    });

    it("does not depend on NOT NULL being reported as a check constraint", async () => {
      // Measured on PostgreSQL 17: a missing value arrives as code 23502 with a column and no constraint
      // name, and no `_notnull` row exists in pg_constraint. The classification for it reads the column.
      const { rows } = await handle.pool.query<{ conname: string }>(
        `select c.conname from pg_constraint c
           join pg_class t on t.oid = c.conrelid
          where t.relname in ('evidence_record', 'business_entity', 'business_contact')
            and c.conname like '%_notnull'`,
      );
      expect(rows).toHaveLength(0);
    });
  });

  describe("shapes the compiler is expected to refuse", () => {
    /**
     * Nothing here runs. The assertion is that `tsc --noEmit` passes, because TypeScript reports an
     * unnecessary `@ts-expect-error` as an error in its own right — so if one of these illegal pairings
     * ever became expressible, the typecheck fails in the direction that matters.
     */
    const unrepresentable = (): void => {
      // @ts-expect-error a confirmed domain has to cite an evidence row
      const confirmedWithoutCitation: DomainClaim = { status: "confirmed", websiteUrl: "https://x.test", domainKey: "x.test" };
      // @ts-expect-error an inferred claim must not carry a citation
      const guessWithCitation: DomainClaim = { status: "inferred", domainKey: "x.test", evidenceId: asEvidenceId(randomUUID()) };
      // @ts-expect-error an absence cannot keep a website value behind it
      const absentWithValue: DomainClaim = { status: "not_found", websiteUrl: "https://x.test" };
      // @ts-expect-error a confirmed contact needs evidence
      const contactWithoutEvidence: ContactClaim = { status: "confirmed", value: "a@b.test" };
      // @ts-expect-error an estimated contact cannot be cited as though it were verified
      const contactWithCitation: ContactClaim = {
        status: "estimated",
        value: "a@b.test",
        evidenceId: asEvidenceId(randomUUID()),
      };
      // @ts-expect-error an absence has no value to report
      const absentContactWithValue: ContactClaim = { status: "not_found", value: "a@b.test" };
      const choosesItsOwnTenant: NewCompany = {
        displayName: "x",
        normalizedName: "x",
        domain: { status: "unknown" },
        // @ts-expect-error the tenant columns belong to the session, never to the caller
        organizationId: asOrganizationId(randomUUID()),
      };
      void [
        confirmedWithoutCitation,
        guessWithCitation,
        absentWithValue,
        contactWithoutEvidence,
        contactWithCitation,
        absentContactWithValue,
        choosesItsOwnTenant,
      ];
    };

    it("is a compile-time rule, which the typecheck enforces in both directions", () => {
      expect(typeof unrepresentable).toBe("function");
    });
  });
});
