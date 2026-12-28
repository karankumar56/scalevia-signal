export type { AuthConfig, AuthMode } from "./config";
export { AuthConfigError, loadAuthConfig } from "./config";

export type { ClaimCarrier, IdentityClaims } from "./claims";
export { identityFromClaims } from "./claims";

export type { AccessTokenVerifier } from "./verifier";
export { bearerToken, createAccessTokenVerifier } from "./verifier";

export type { AuthFailureCode, AuthFailureStatus } from "./failures";
export { AUTH_FAILURE_CODES, AuthError, authFailureStatus } from "./failures";
