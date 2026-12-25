export * from "./enums";
export * from "./common";
export * from "./tenancy";
export * from "./evidence";
export * from "./company";

import { businessContact, businessEntity } from "./company";
import { evidenceRecord } from "./evidence";
import {
  appUser,
  auditEvent,
  invitation,
  membership,
  organization,
  workspace,
  workspaceMember,
} from "./tenancy";

/** Everything `drizzle-kit` and the migration tests iterate over. */
export const schema = {
  organization,
  workspace,
  appUser,
  membership,
  workspaceMember,
  invitation,
  auditEvent,
  evidenceRecord,
  businessEntity,
  businessContact,
};
