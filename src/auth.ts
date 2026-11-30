import { createHmac, timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import { OAuth2Client } from "google-auth-library";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

// OAuth 2.1 for the hosted connector, with Google sign-in through Firebase Authentication.
// Everything is a signed token (clients, auth codes, access and refresh tokens), so the server
// keeps no OAuth state and survives restarts on free hosting.
// Env: AUTH_SECRET (long random string; derived from FIREBASE_SERVICE_ACCOUNT if unset), FIREBASE_WEB_CONFIG (the web app config JSON from Firebase).
// AUTH_DEV_MODE=1 swaps Google for a plain email box, for local testing only.

const ACCESS_TTL = 3600;
const REFRESH_TTL = 90 * 86400;

export interface SignedInUser {
  uid: string;
  email?: string;
  name?: string;
  provider?: string;
}

/** AUTH_SECRET, or a stable secret derived from the Firebase service-account key when it isn't set. */
function authSecret(): string | undefined {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  try {
    const key = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT ?? "").private_key;
    return key ? createHmac("sha256", key).update("storepulse-auth").digest("base64url") : undefined;
  } catch {
    return undefined;
  }
}

/** Names of the settings sign-in still needs (for /health; never values). */
export function missingAuthConfig() {
  const missing: string[] = [];
  if (!authSecret()) missing.push("AUTH_SECRET");
  if (process.env.AUTH_DEV_MODE !== "1") {
    if (!process.env.FIREBASE_WEB_CONFIG) missing.push("FIREBASE_WEB_CONFIG");
    else if (!firebaseWebConfig()?.projectId) missing.push("FIREBASE_WEB_CONFIG (unreadable: needs apiKey, authDomain, projectId)");
  }
  return missing;
}

export function authConfigured() {
  return missingAuthConfig().length === 0;
}

function hmac(data: string) {
  return createHmac("sha256", authSecret()!).update(data).digest("base64url");
}

export function signToken(payload: Record<string, unknown>, ttlSeconds: number) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString("base64url");
  return `${body}.${hmac(body)}`;
}

export function readToken<T = any>(token: string, typ: string): T {
  const [body, sig] = String(token).split(".");
  if (!body || !sig) throw new InvalidTokenError("Malformed token");
  const expected = Buffer.from(hmac(body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw new InvalidTokenError("Bad token signature");
  const payload = JSON.parse(Buffer.from(body, "base64url").toString());
  if (payload.typ !== typ) throw new InvalidTokenError(`Expected a ${typ} token`);
  if (payload.exp < Math.floor(Date.now() / 1000)) throw new InvalidTokenError("Token expired");
  return payload;
}

/** Accepts the config as JSON or as pasted from Firebase's snippet (`const firebaseConfig = { apiKey: "..." }`). */
export function firebaseWebConfig(): Record<string, string> | undefined {
  const raw = process.env.FIREBASE_WEB_CONFIG;
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    const pairs = [...raw.matchAll(/["']?(\w+)["']?\s*:\s*["']([^"']*)["']/g)].map((m) => [m[1], m[2]]);
    return pairs.length ? Object.fromEntries(pairs) : undefined;
  }
}

const certsClient = new OAuth2Client();
let certs: { value: Record<string, string>; until: number } | undefined;

/** Verifies a Firebase Authentication ID token from the sign-in page. */
export async function verifyFirebaseIdToken(idToken: string): Promise<SignedInUser> {
  if (process.env.AUTH_DEV_MODE === "1" && idToken.startsWith("dev:")) {
    const email = idToken.slice(4).trim().toLowerCase();
    return { uid: `dev-${email}`, email, name: email.split("@")[0], provider: "dev" };
  }
  const projectId = firebaseWebConfig()?.projectId;
  if (!projectId) throw new Error("FIREBASE_WEB_CONFIG is not set");
  if (!certs || certs.until < Date.now()) {
    const res = await fetch("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
    certs = { value: await res.json(), until: Date.now() + maxAge * 1000 };
  }
  const ticket = await certsClient.verifySignedJwtWithCertsAsync(idToken, certs.value, projectId, [`https://securetoken.google.com/${projectId}`]);
  const p: any = ticket.getPayload();
  return { uid: p.sub, email: p.email, name: p.name, provider: p.firebase?.sign_in_provider };
}

/** Registered clients are encoded into their own client_id; confidential clients get a secret derived from it. */
const clientsStore: OAuthRegisteredClientsStore = {
  getClient(clientId) {
    try {
      const meta = readToken<OAuthClientInformationFull & { typ: string; exp: number }>(clientId, "client");
      const { typ, exp, ...rest } = meta as any;
      return { ...rest, client_id: clientId, ...(rest.token_endpoint_auth_method !== "none" ? { client_secret: hmac(`secret:${clientId}`) } : {}) };
    } catch {
      return undefined;
    }
  },
  registerClient(client) {
    const { client_secret, client_secret_expires_at, ...meta } = client as any;
    const client_id = signToken({ typ: "client", ...meta }, 10 * 365 * 86400);
    const isPublic = meta.token_endpoint_auth_method === "none";
    return { ...meta, client_id, client_id_issued_at: Math.floor(Date.now() / 1000), ...(isPublic ? {} : { client_secret: hmac(`secret:${client_id}`), client_secret_expires_at: 0 }) };
  },
};

function issueTokens(clientId: string, user: SignedInUser): OAuthTokens {
  const claims = { cid: clientId, uid: user.uid, email: user.email, name: user.name };
  return {
    access_token: signToken({ typ: "access", ...claims }, ACCESS_TTL),
    token_type: "bearer",
    expires_in: ACCESS_TTL,
    refresh_token: signToken({ typ: "refresh", ...claims }, REFRESH_TTL),
  };
}

export function createAuthProvider(renderSignIn: (res: Response, request: string) => void): OAuthServerProvider {
  return {
    clientsStore,

    async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
      const request = signToken({
        typ: "authreq", cid: client.client_id, clientName: client.client_name, redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge, state: params.state, scopes: params.scopes, resource: params.resource?.href,
      }, 900);
      renderSignIn(res, request);
    },

    async challengeForAuthorizationCode(client, code) {
      const c = readToken(code, "code");
      if (c.cid !== client.client_id) throw new InvalidGrantError("Code was issued to another client");
      return c.codeChallenge;
    },

    async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
      let c: any;
      try {
        c = readToken(code, "code");
      } catch (e: any) {
        throw new InvalidGrantError(e.message);
      }
      if (c.cid !== client.client_id) throw new InvalidGrantError("Code was issued to another client");
      if (redirectUri && redirectUri !== c.redirectUri) throw new InvalidGrantError("redirect_uri mismatch");
      return issueTokens(client.client_id, c);
    },

    async exchangeRefreshToken(client, refreshToken) {
      let r: any;
      try {
        r = readToken(refreshToken, "refresh");
      } catch (e: any) {
        throw new InvalidGrantError(e.message);
      }
      if (r.cid !== client.client_id) throw new InvalidGrantError("Refresh token was issued to another client");
      return issueTokens(client.client_id, r);
    },

    async verifyAccessToken(token): Promise<AuthInfo> {
      const t = readToken(token, "access");
      return { token, clientId: t.cid, scopes: [], expiresAt: t.exp, extra: { uid: t.uid, email: t.email, name: t.name } };
    },
  };
}

/** Called by the sign-in page after Google sign-in: turns the ID token into an authorization code redirect. */
export async function completeSignIn(request: string, idToken: string, onUser: (u: SignedInUser) => Promise<void>) {
  const r = readToken(request, "authreq");
  const user = await verifyFirebaseIdToken(idToken);
  await onUser(user).catch((e) => console.error("recordSignIn failed:", e.message));
  const code = signToken({ typ: "code", cid: r.cid, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge, ...user }, 300);
  const url = new URL(r.redirectUri);
  url.searchParams.set("code", code);
  if (r.state) url.searchParams.set("state", r.state);
  return url.href;
}
