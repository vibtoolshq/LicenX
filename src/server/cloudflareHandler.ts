import { loadStorage, storageStatus, prepareAssetUpload, assertPublicAssetKey, publicAssetHeaders, privateBackupHeaders, backupRecord, saveBackup, readBackup, backupFailure, storageError } from "./storage/index.js";
import crypto from "node:crypto";
import {
  ADMIN_CSRF_COOKIE,
  ADMIN_SESSION_COOKIE,
  clearAdminSessionCookie,
  createAdminCsrfCookie,
  createAdminSessionCookie,
  getCookieValue,
  hasBrowserRequestHeaders,
  isValidAdminCsrfRequest,
} from "./adminAuthCookies.js";
import {
  clearAdminLoginAttempts,
  createAdminLoginAttemptKey,
  getAdminLoginRateLimit,
  recordFailedAdminLoginAttempt,
} from "./adminLoginRateLimit.js";
import {
  canonicalJson,
  createSessionToken,
  generateAdminApiKey,
  generateLicenseKey,
  generateLicensePin,
  generateRSAKeyPair,
  hashAdminApiSecret,
  hashPassword,
  signPayloadForCloudflare,
  verifyPassword,
  verifySessionToken,
} from "./crypto.js";
import { getDbClient, initDatabaseSchema, isTursoPlaceholder } from "./db.js";
import { acceptDeviceStats, allowDeviceStatsIp, DeviceStatsError, getLicenseDeviceStats, issueDeviceStatsSession, refreshDeviceStatsSession } from "./deviceStats.js";
import { decodeAdminLicensePathKey, validateAdminLicenseCreation } from "./adminApiInput.js";
import { createAdminApiRateLimiter } from "./adminApiRateLimiter.js";
import { runRestrictedPublicLicenseCheck, PUBLIC_CHECK_MAX_BODY_BYTES } from "./restrictedPublicLicenseCheck.js";
import { createPublicApiDomain, getPublicApiControl, PublicApiControlError, revokePublicApiDomain, setPublicApiEnabled, updatePublicApiDomain } from "./publicLicenseApiControl.js";
import {
  bindDeviceWithinLimit,
  getDeviceLeaseSeconds,
} from "./deviceBinding.js";
import {
  DEFAULT_DEVICE_LEASE_SECONDS,
  DEFAULT_OFFLINE_GRACE_SECONDS,
  DEFAULT_PING_INTERVAL_SECONDS,
  isValidAppLicensePolicy,
} from "./licensePolicy.js";
import { isPublicAccessEnabled } from "./publicAccessSettings.js";
import { R2Config, testR2Connection } from "./r2.js";
import {
  clearUserControlPinAttempts,
  getUserControlPinRateLimit,
  recordFailedUserControlPinAttempt,
} from "./userControlRateLimit.js";

const SAFE_SERVER_ERROR = "Internal server error";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Requested-With, X-CSRF-Token, X-LicenX-Diagnostic-Request-ID",
};

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

function isValidLicenseValidationPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }

  const fields = payload as Record<string, unknown>;
  if (
    typeof fields.license_key !== "string" ||
    !fields.license_key.trim() ||
    typeof fields.hwid !== "string" ||
    !fields.hwid.trim()
  ) {
    return false;
  }

  return [
    "app_name",
    "device_name",
    "os_info",
    "app_version",
    "client_version",
  ].every((fieldName) => {
    const value = fields[fieldName];
    return value === undefined || typeof value === "string";
  });
}

const DIAGNOSTIC_REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function redactValidationDiagnosticText(
  value: string,
  request: Request,
  env: any,
  body: any,
): string {
  let redacted = value.replace(
    /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g,
    "[REDACTED PEM]",
  );
  redacted = redacted.replace(
    /\b(?:libsql|https?|postgres(?:ql)?|mysql):\/\/[^\s"'<>]+/gi,
    "[REDACTED DATABASE URL]",
  );
  const sensitiveBodyValues: unknown[] = [];
  let inspectedBodyFields = 0;
  const collectSensitiveBodyValues = (candidate: unknown, depth = 0): void => {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      depth > 4 ||
      inspectedBodyFields >= 200
    ) {
      return;
    }

    for (const [name, fieldValue] of Object.entries(candidate)) {
      inspectedBodyFields += 1;
      if (
        /(license.?key|hwid|secret|password|token|credential|authorization|cookie|private|access.?key)/i.test(
          name,
        )
      ) {
        sensitiveBodyValues.push(fieldValue);
      }
      collectSensitiveBodyValues(fieldValue, depth + 1);
      if (inspectedBodyFields >= 200) return;
    }
  };
  collectSensitiveBodyValues(body);

  const sensitiveHeaders: string[] = [];
  for (const [name, headerValue] of request.headers) {
    if (/(authorization|cookie|csrf|token|secret|api.?key)/i.test(name)) {
      sensitiveHeaders.push(headerValue);
      const bearerToken = headerValue.match(/^Bearer\s+(.+)$/i)?.[1];
      if (bearerToken) sensitiveHeaders.push(bearerToken);
    }
  }

  const secretValues: unknown[] = [
    ...sensitiveBodyValues,
    ...sensitiveHeaders,
    ...Object.entries(env ?? {})
      .filter(([name]) =>
        /(SECRET|TOKEN|PASSWORD|PRIVATE|DATABASE|CREDENTIAL|ACCESS_KEY)/i.test(
          name,
        ),
      )
      .map(([, secret]) => secret),
  ];

  for (const secret of secretValues) {
    if (typeof secret === "string" && secret.length >= 4) {
      redacted = redacted.split(secret).join("[REDACTED]");
    }
  }

  return redacted;
}

// In-memory admin auth caching to prevent redundant DB roundtrips on every request
let cachedAdminConfig: {
  jwtSecret: string;
  username: string;
  cachedAt: number;
  db: ReturnType<typeof getDbClient>;
} | null = null;
const ADMIN_CONFIG_CACHE_TTL = 60 * 1000; // 60 seconds cache

export function invalidateAdminConfigCache(): void {
  cachedAdminConfig = null;
}

// Admin Bearer Authentication (High Performance Cached)
async function verifyAdminAuth(
  request: Request,
  env: any,
): Promise<{
  authorized: boolean;
  username?: string;
  error?: string;
  status?: number;
}> {
  try {
    const authHeader =
      request.headers.get("authorization") ||
      request.headers.get("Authorization");
    const cookieToken = getCookieValue(
      request.headers.get("cookie"),
      ADMIN_SESSION_COOKIE,
    );
    const useCookie = !authHeader && Boolean(cookieToken);
    const token = authHeader?.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : useCookie
        ? cookieToken
        : null;
    if (!token) {
      return { authorized: false, error: "Unauthorized: Missing token" };
    }

    if (
      useCookie &&
      !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase()) &&
      !isValidAdminCsrfRequest(request)
    ) {
      return {
        authorized: false,
        error: "Invalid CSRF token",
        status: 403,
      };
    }
    const now = Date.now();
    const authDb = getDbClient(env);
    let jwtSecret = "";
    let username = "";

    if (
      cachedAdminConfig &&
      cachedAdminConfig.db === authDb &&
      now - cachedAdminConfig.cachedAt < ADMIN_CONFIG_CACHE_TTL
    ) {
      jwtSecret = cachedAdminConfig.jwtSecret;
      username = cachedAdminConfig.username;
    } else {
      const db = getDbClient(env);
      const configResult = await db.execute(
        "SELECT jwt_secret, username FROM admin_config LIMIT 1",
      );

      if (configResult.rows.length === 0) {
        return { authorized: false, error: "System not initialized" };
      }

      const configRow = configResult.rows[0];
      jwtSecret = configRow.jwt_secret as string;
      username = configRow.username as string;
      cachedAdminConfig = { jwtSecret, username, cachedAt: now, db: authDb };
    }

    const session = verifySessionToken(token, jwtSecret);

    if (!session) {
      return {
        authorized: false,
        error: "Unauthorized: Invalid or expired token",
      };
    }

    return { authorized: true, username: session.username };
  } catch (error: unknown) {
    throw error;
  }
}

// Verify Admin API Key with permissions check for Cloudflare.
// Each worker has a bounded local limiter; CF supplies the connecting IP.
const cfAdminApiRateLimits = createAdminApiRateLimiter();

async function verifyAdminApiKey(
  request: Request,
  env: any,
  requiredScope?: string,
): Promise<{
  authorized: boolean;
  apiKey?: any;
  error?: string;
  status?: number;
}> {
  try {
    const clientIp = request.headers.get("cf-connecting-ip") || "unknown";
    if (!cfAdminApiRateLimits.check(clientIp)) {
      return {
        authorized: false,
        error:
          "Too Many Requests: Rate limit exceeded (max 120 requests/minute). Please slow down.",
        status: 429,
      };
    }
    const authHeader =
      request.headers.get("authorization") ||
      request.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return {
        authorized: false,
        error:
          "Unauthorized: Missing or malformed Bearer token in Authorization header",
        status: 401,
      };
    }

    const secret = authHeader.substring(7).trim();
    if (!secret || !secret.startsWith("vcon_sec_")) {
      return {
        authorized: false,
        error: "Unauthorized: Invalid Admin API secret key format",
        status: 401,
      };
    }

    const secretHash = hashAdminApiSecret(secret);
    const db = getDbClient(env);
    const result = await db.execute({
      sql: "SELECT id, name, key_prefix, secret_hash, permissions_json, app_id, status FROM admin_api_keys WHERE secret_hash = ? LIMIT 1",
      args: [secretHash],
    });

    if (result.rows.length === 0) {
      return {
        authorized: false,
        error: "Unauthorized: Invalid Admin API secret key",
        status: 401,
      };
    }

    const apiKey = result.rows[0];
    if (apiKey.status !== "active") {
      return {
        authorized: false,
        error: "Forbidden: Admin API key is " + apiKey.status,
        status: 403,
      };
    }

    if (requiredScope) {
      let permissions: string[] = [];
      try {
        permissions = JSON.parse((apiKey.permissions_json as string) || "[]");
      } catch {
        permissions = [];
      }

      if (
        !permissions.includes(requiredScope) &&
        !permissions.includes("admin:*")
      ) {
        return {
          authorized: false,
          error: "Forbidden: API key lacks required scope " + requiredScope,
          status: 403,
        };
      }
    }

    // Update last_used_at timestamp asynchronously
    db.execute({
      sql: "UPDATE admin_api_keys SET last_used_at = ? WHERE id = ?",
      args: [Date.now(), apiKey.id],
    }).catch((err) => {
      const errorText =
        err instanceof Error ? err.stack || err.message : String(err);
      console.error(
        "[Admin API Key] Failed to update last_used_at:",
        redactValidationDiagnosticText(errorText, request, env, {}),
      );
    });

    return {
      authorized: true,
      apiKey: {
        id: apiKey.id,
        name: apiKey.name,
        key_prefix: apiKey.key_prefix,
        app_id: apiKey.app_id || null,
      },
    };
  } catch (error: unknown) {
    throw error;
  }
}

/**
 * Main Cloudflare Pages Functions Request Handler
 * Handles all /api/* and /v1/* endpoints seamlessly on Edge runtimes
 */
export async function handleCloudflareApi(
  request: Request,
  env: any,
): Promise<Response> {
  // Intercept the backend-only check before legacy permissive CORS/preflight and body parser.
  if (new URL(request.url).pathname === "/api/v1/public/license/check") {
    let input: unknown = null;
    if (request.method === "POST") {
      const declaredLength = Number(request.headers.get("content-length") || 0);
      if (declaredLength > PUBLIC_CHECK_MAX_BODY_BYTES) {
        return new Response(JSON.stringify({ valid: false, code: "PAYLOAD_TOO_LARGE" }), {
          status: 413, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
      try {
        const reader = request.body?.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        if (reader) {
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > PUBLIC_CHECK_MAX_BODY_BYTES) {
              await reader.cancel();
              return new Response(JSON.stringify({ valid: false, code: "PAYLOAD_TOO_LARGE" }), {
                status: 413, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
              });
            }
            chunks.push(part.value);
          }
        }
        const payload = new Uint8Array(size);
        let offset = 0;
        for (const part of chunks) { payload.set(part, offset); offset += part.byteLength; }
        input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
      } catch {
        return new Response(JSON.stringify({ valid: false, code: "INVALID_REQUEST" }), {
          status: 400, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
    }
    const checkEnabled = env?.PUBLIC_LICENSE_CHECK_ENABLED ??
      (typeof process !== "undefined" ? process.env.PUBLIC_LICENSE_CHECK_ENABLED : undefined);
    const checkRateSecret = env?.PUBLIC_LICENSE_CHECK_RATE_SECRET ??
      (typeof process !== "undefined" ? process.env.PUBLIC_LICENSE_CHECK_RATE_SECRET : undefined);
    if (checkEnabled === "false") {
      return new Response(JSON.stringify({ valid: false, code: "UNAVAILABLE" }), {
        status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
    const result = await runRestrictedPublicLicenseCheck({
      db: getDbClient(env),
      enabled: checkEnabled,
      rateSecret: checkRateSecret,
      clientIp: request.headers.get("cf-connecting-ip") || "unknown",
      authorization: request.headers.get("authorization"),
      origin: request.headers.get("origin"),
      claimedToolOrigin: request.headers.get("x-licenx-tool-origin"),
      contentType: request.headers.get("content-type"),
      input,
      method: request.method,
    });
    return new Response(JSON.stringify(result.body), { status: result.status, headers: result.headers });
  }
  // 1. Handle CORS Preflight
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  // 2. Parse URL and Method
  const url = new URL(request.url);
  let pathname = url.pathname;
  const method = request.method.toUpperCase();

  // Normalize path by stripping /api if present, but preserving /v1
  let normalizedPath = pathname;
  if (normalizedPath.startsWith("/api/")) {
    normalizedPath = normalizedPath.substring(4); // '/api/v1/...' -> '/v1/...' or '/api/setup' -> '/setup'
  }
  if (normalizedPath.length > 1 && normalizedPath.endsWith("/")) {
    normalizedPath = normalizedPath.replace(/\/+$/, "");
  }

  // Parse Body for non-GET requests
  let body: any = {};
  let bodyParseFailed = false;
  if (method !== "GET" && method !== "HEAD") {
    try {
      const text = await request.text();
      if (text) {
        body = JSON.parse(text);
      }
    } catch {
      body = {};
      bodyParseFailed = true;
    }
  }

  const isLicenseValidationRequest =
    normalizedPath === "/v1/license/validate" && method === "POST";
  const providedDiagnosticRequestId = request.headers.get(
    "x-licenx-diagnostic-request-id",
  );
  const diagnosticRequestId = isLicenseValidationRequest
    ? providedDiagnosticRequestId &&
      DIAGNOSTIC_REQUEST_ID_PATTERN.test(providedDiagnosticRequestId)
      ? providedDiagnosticRequestId
      : crypto.randomUUID()
    : null;
  let validationStage = isLicenseValidationRequest ? "database_client" : null;
  let adminDiagnosticsAuthorized = false;

  if (isLicenseValidationRequest && !isValidLicenseValidationPayload(body)) {
    return jsonResponse(
      {
        valid: false,
        code: "INVALID_REQUEST",
        message: "Invalid validation request",
      },
      400,
    );
  }

  // Extract client IP
  const ip =
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    "127.0.0.1";

  try {
    if (isLicenseValidationRequest) validationStage = "database_client";
    const db = getDbClient(env);

    // Auto-initialize schema on first request if needed
    if (isLicenseValidationRequest) validationStage = "schema_init";
    await initDatabaseSchema(env);
    if (isLicenseValidationRequest) validationStage = "route_dispatch";

    if (isLicenseValidationRequest && providedDiagnosticRequestId) {
      validationStage = "admin_authorization";
      const auth = await verifyAdminAuth(request, env);
      adminDiagnosticsAuthorized = auth.authorized;
      validationStage = "request_validation";
    }

    // -----------------------------------------------------------------
    // HEALTH CHECK
    // -----------------------------------------------------------------
    if (normalizedPath === "/health") {
      return jsonResponse({
        status: "online",
        system: "VCON License Engine",
        time: Date.now(),
      });
    }

    // -----------------------------------------------------------------
    // PYTHON SDK DOWNLOAD
    // -----------------------------------------------------------------
    if (normalizedPath === "/sdk/download/python") {
      // Redirect to static zip asset deployed in dist/
      const zipUrl = new URL("/licenx-python-sdk.zip", request.url).toString();
      return Response.redirect(zipUrl, 302);
    }

    // -----------------------------------------------------------------
    // SETUP & INITIALIZATION
    // -----------------------------------------------------------------
    if (normalizedPath === "/setup/status" && method === "GET") {
      const result = await db.execute(
        "SELECT id, username, ed25519_public_key, r2_config_json FROM admin_config LIMIT 1",
      );
      const isInitialized = result.rows.length > 0;
      let r2Configured = false;
      const rawUrl =
        env?.TURSO_DATABASE_URL ||
        env?.DATABASE_URL ||
        (typeof process !== "undefined"
          ? process.env?.TURSO_DATABASE_URL
          : "") ||
        "";
      const rawToken =
        env?.TURSO_AUTH_TOKEN ||
        (typeof process !== "undefined" ? process.env?.TURSO_AUTH_TOKEN : "") ||
        "";
      const hasTurso = !isTursoPlaceholder(rawUrl, rawToken);

      if (isInitialized) {
        const row = result.rows[0];
        if (row.r2_config_json) {
          try {
            const r2 = JSON.parse(row.r2_config_json as string);
            r2Configured = Boolean(
              r2.accountId &&
              r2.accessKeyId &&
              r2.secretAccessKey &&
              r2.bucketName,
            );
          } catch {
            // ignore
          }
        }
      }

      return jsonResponse({
        initialized: isInitialized,
        adminUsername: null, // do not leak admin username
        r2Configured,
        ...storageStatus(result.rows[0]?.r2_config_json, { runtime: "cloudflare", env }),
        hasTursoEnv: hasTurso,
        serverTime: Date.now(),
      });
    }

    if (normalizedPath === "/setup/init" && method === "POST") {
      if (
        hasBrowserRequestHeaders(request) &&
        !isValidAdminCsrfRequest(request)
      ) {
        return errorResponse("Invalid CSRF token", 403);
      }

      const existing = await db.execute("SELECT id FROM admin_config LIMIT 1");
      if (existing.rows.length > 0) {
        return errorResponse("Admin is already initialized. Please login.");
      }

      const { username, password, r2Config } = body;
      if (!username || !password) {
        return errorResponse("Username and password are required");
      }

      if (typeof password !== "string" || password.length < 12) {
        return errorResponse("Password must be at least 12 characters");
      }

      const keypair = generateRSAKeyPair(2048);
      const jwtSecret = crypto.randomBytes(32).toString("hex");
      const passwordHash = hashPassword(password);
      const now = Date.now();
      const id = "admin_" + crypto.randomBytes(8).toString("hex");
      const r2Json = r2Config ? JSON.stringify(r2Config) : null;

      await db.execute({
        sql: `INSERT INTO admin_config (id, username, password_hash, jwt_secret, ed25519_private_key, ed25519_public_key, r2_config_json, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          id,
          username.trim(),
          passwordHash,
          jwtSecret,
          keypair.privateKeyPem,
          keypair.publicKeyPem,
          r2Json,
          now,
          now,
        ],
      });

      invalidateAdminConfigCache();

      const token = createSessionToken(
        {
          username: username.trim(),
          exp: Math.floor(Date.now() / 1000) + 86400 * 30,
        },
        jwtSecret,
      );

      return jsonResponse(
        {
          success: true,
          username: username.trim(),
          publicKeyPem: keypair.publicKeyPem,
        },
        200,
        { "Set-Cookie": createAdminSessionCookie(token) },
      );
    }

    // -----------------------------------------------------------------
    // AUTHENTICATION
    // -----------------------------------------------------------------
    if (normalizedPath === "/auth/csrf" && method === "GET") {
      const existingToken = getCookieValue(
        request.headers.get("cookie"),
        ADMIN_CSRF_COOKIE,
      );
      const csrfToken =
        existingToken && /^[0-9a-f]{64}$/.test(existingToken)
          ? existingToken
          : crypto.randomBytes(32).toString("hex");
      return jsonResponse({ csrfToken }, 200, {
        "Set-Cookie": createAdminCsrfCookie(csrfToken),
      });
    }

    if (normalizedPath === "/auth/logout" && method === "POST") {
      if (
        hasBrowserRequestHeaders(request) &&
        !isValidAdminCsrfRequest(request)
      ) {
        return errorResponse("Invalid CSRF token", 403);
      }
      return jsonResponse({ success: true }, 200, {
        "Set-Cookie": clearAdminSessionCookie(),
      });
    }

    if (normalizedPath === "/auth/login" && method === "POST") {
      if (
        hasBrowserRequestHeaders(request) &&
        !isValidAdminCsrfRequest(request)
      ) {
        return errorResponse("Invalid CSRF token", 403);
      }

      const { username, password } = body;
      if (!username || !password) {
        return errorResponse("Username and password required");
      }

      const attemptKey = createAdminLoginAttemptKey(username, ip);
      const currentLimit = await getAdminLoginRateLimit(db, attemptKey);
      if (currentLimit.blocked) {
        return jsonResponse(
          { error: "Too many login attempts. Try again later." },
          429,
          { "Retry-After": String(currentLimit.retryAfterSeconds) },
        );
      }

      const result = await db.execute({
        sql: "SELECT username, password_hash, jwt_secret FROM admin_config WHERE username = ? LIMIT 1",
        args: [username.trim()],
      });

      if (result.rows.length === 0) {
        const limit = await recordFailedAdminLoginAttempt(db, attemptKey);
        return jsonResponse(
          {
            error: limit.blocked
              ? "Too many login attempts. Try again later."
              : "Invalid credentials",
          },
          limit.blocked ? 429 : 401,
          limit.blocked
            ? { "Retry-After": String(limit.retryAfterSeconds) }
            : {},
        );
      }

      const row = result.rows[0];
      const isValid = verifyPassword(password, row.password_hash as string);
      if (!isValid) {
        const limit = await recordFailedAdminLoginAttempt(db, attemptKey);
        return jsonResponse(
          {
            error: limit.blocked
              ? "Too many login attempts. Try again later."
              : "Invalid credentials",
          },
          limit.blocked ? 429 : 401,
          limit.blocked
            ? { "Retry-After": String(limit.retryAfterSeconds) }
            : {},
        );
      }

      await clearAdminLoginAttempts(db, attemptKey);
      const token = createSessionToken(
        {
          username: row.username as string,
          exp: Math.floor(Date.now() / 1000) + 86400 * 30,
        },
        row.jwt_secret as string,
      );

      return jsonResponse(
        {
          success: true,
          username: row.username,
        },
        200,
        { "Set-Cookie": createAdminSessionCookie(token) },
      );
    }

    if (normalizedPath === "/auth/me" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const configResult = await db.execute(
        "SELECT ed25519_public_key, r2_config_json FROM admin_config LIMIT 1",
      );
      const row = configResult.rows[0];

      return jsonResponse({
        authenticated: true,
        username: auth.username,
        publicKeyPem: row ? row.ed25519_public_key : null,
        r2Configured: row && row.r2_config_json ? true : false,
      });
    }

    if (normalizedPath === "/auth/update-credentials" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const { currentPassword, newUsername, newPassword } = body;
      if (
        newPassword !== undefined &&
        (typeof newPassword !== "string" || newPassword.length < 12)
      ) {
        return errorResponse("Password must be at least 12 characters");
      }
      const configResult = await db.execute(
        "SELECT id, username, password_hash, jwt_secret FROM admin_config LIMIT 1",
      );
      if (configResult.rows.length === 0)
        return errorResponse("Admin config not found");

      const row = configResult.rows[0];
      const isCurrentValid = verifyPassword(
        currentPassword,
        row.password_hash as string,
      );
      if (!isCurrentValid)
        return errorResponse("Current password incorrect", 401);

      const targetUsername = newUsername
        ? newUsername.trim()
        : (row.username as string);
      const targetPasswordHash = newPassword
        ? hashPassword(newPassword)
        : (row.password_hash as string);
      const newJwtSecret = crypto.randomBytes(32).toString("hex");

      await db.execute({
        sql: "UPDATE admin_config SET username = ?, password_hash = ?, jwt_secret = ?, updated_at = ? WHERE id = ?",
        args: [
          targetUsername,
          targetPasswordHash,
          newJwtSecret,
          Date.now(),
          row.id as string,
        ],
      });

      invalidateAdminConfigCache();

      const token = createSessionToken(
        {
          username: targetUsername,
          exp: Math.floor(Date.now() / 1000) + 86400 * 30,
        },
        newJwtSecret,
      );

      return jsonResponse(
        {
          success: true,
          username: targetUsername,
        },
        200,
        { "Set-Cookie": createAdminSessionCookie(token) },
      );
    }

    // -----------------------------------------------------------------
    // APPLICATIONS
    // -----------------------------------------------------------------
    if (normalizedPath === "/apps" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const search = url.searchParams.get("search");
      const status = url.searchParams.get("status");
      const limit = Number(url.searchParams.get("limit") || "50");
      const offset = Number(url.searchParams.get("offset") || "0");

      let query = `
        SELECT a.*,
          (SELECT COUNT(*) FROM licenses l WHERE l.app_id = a.id) as licenses_count
        FROM apps a
        WHERE 1=1
      `;
      const args: any[] = [];

      if (search && search.trim()) {
        query += ` AND (a.app_slug LIKE ? OR a.display_name LIKE ? OR a.description LIKE ?)`;
        const term = `%${search.trim()}%`;
        args.push(term, term, term);
      }

      if (status && status !== "all") {
        query += ` AND a.status = ?`;
        args.push(status);
      }

      query += ` ORDER BY a.created_at DESC LIMIT ? OFFSET ?`;
      args.push(limit, offset);

      let countQuery = `SELECT COUNT(*) as total FROM apps a WHERE 1=1`;
      const countArgs: any[] = [];
      if (search && search.trim()) {
        countQuery += ` AND (a.app_slug LIKE ? OR a.display_name LIKE ? OR a.description LIKE ?)`;
        const term = `%${search.trim()}%`;
        countArgs.push(term, term, term);
      }
      if (status && status !== "all") {
        countQuery += ` AND a.status = ?`;
        countArgs.push(status);
      }

      const [result, countRes] = await Promise.all([
        db.execute({ sql: query, args }),
        db.execute({ sql: countQuery, args: countArgs }),
      ]);
      const total = Number(countRes.rows[0]?.total || 0);

      return jsonResponse({
        apps: result.rows,
        total,
        limit,
        offset,
      });
    }

    if (normalizedPath === "/apps" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const { app_slug, display_name, min_version, app_secret, description } =
        body;
      if (!app_slug || !display_name)
        return errorResponse("app_slug and display_name are required");

      const cleanSlug = app_slug
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "-");

      // Check if slug exists
      const existing = await db.execute({
        sql: "SELECT id FROM apps WHERE app_slug = ? LIMIT 1",
        args: [cleanSlug],
      });
      if (existing.rows.length > 0) {
        return errorResponse(
          `App with identifier "${cleanSlug}" already exists`,
          400,
        );
      }

      const now = Date.now();
      const id = "app_" + crypto.randomBytes(8).toString("hex");
      const secret = app_secret
        ? app_secret.trim()
        : "sec_" + crypto.randomBytes(16).toString("hex");

      await db.execute({
        sql: `INSERT INTO apps (id, app_slug, display_name, min_version, status, app_secret, description, created_at, updated_at)
              VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
        args: [
          id,
          cleanSlug,
          display_name.trim(),
          min_version || "1.0.0",
          secret,
          description || null,
          now,
          now,
        ],
      });

      const createdApp = {
        id,
        app_slug: cleanSlug,
        display_name: display_name.trim(),
        min_version: min_version || "1.0.0",
        status: "active",
        app_secret: secret,
        description: description || null,
        device_lease_seconds: DEFAULT_DEVICE_LEASE_SECONDS,
        ping_interval_seconds: DEFAULT_PING_INTERVAL_SECONDS,
        offline_grace_seconds: DEFAULT_OFFLINE_GRACE_SECONDS,
        realtime_websocket_enabled: 0,
        keep_login_on_network_error: 0,
        created_at: now,
        updated_at: now,
        licenses_count: 0,
      };

      return jsonResponse({
        success: true,
        app: createdApp,
        ...createdApp,
      });
    }

    if (
      normalizedPath.startsWith("/apps/") &&
      normalizedPath !== "/apps/bulk-action"
    ) {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      // GET /apps/:id/config
      if (normalizedPath.endsWith("/config") && method === "GET") {
        const appId = normalizedPath
          .replace("/apps/", "")
          .replace("/config", "");
        const [appRes, configRes] = await Promise.all([
          db.execute({
            sql: "SELECT * FROM apps WHERE id = ? LIMIT 1",
            args: [appId],
          }),
          db.execute("SELECT ed25519_public_key FROM admin_config LIMIT 1"),
        ]);

        if (appRes.rows.length === 0) {
          return errorResponse("App not found", 404);
        }

        const app = appRes.rows[0];
        const publicKeyPem =
          configRes.rows.length > 0
            ? (configRes.rows[0].ed25519_public_key as string)
            : "";
        const serverUrl = env?.APP_URL || url.origin;

        const clientConfig = {
          server_url: serverUrl,
          app_name: app.app_slug,
          display_name: app.display_name,
          min_version: app.min_version,
          ping_interval_seconds: Number(
            app.ping_interval_seconds ?? DEFAULT_PING_INTERVAL_SECONDS,
          ),
          offline_grace_seconds: Number(
            app.offline_grace_seconds ?? DEFAULT_OFFLINE_GRACE_SECONDS,
          ),
          enable_background_heartbeat: true,
          public_key_pem: publicKeyPem,
          generated_at: new Date().toISOString(),
        };

        return new Response(JSON.stringify(clientConfig, null, 2), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Content-Disposition": `attachment; filename="${app.app_slug}_vcon_config.json"`,
            ...corsHeaders,
          },
        });
      }

      // PATCH /apps/:id
      if (method === "PATCH") {
        const appId = normalizedPath.replace("/apps/", "");
        const {
          display_name,
          min_version,
          status,
          description,
          device_lease_seconds,
          ping_interval_seconds,
          offline_grace_seconds,
          realtime_websocket_enabled,
          keep_login_on_network_error,
        } = body;

        const fields: string[] = [];
        const args: any[] = [];

        if (display_name !== undefined) {
          fields.push("display_name = ?");
          args.push(display_name.trim());
        }
        if (min_version !== undefined) {
          fields.push("min_version = ?");
          args.push(min_version.trim());
        }
        if (status !== undefined) {
          fields.push("status = ?");
          args.push(status);
        }
        if (description !== undefined) {
          fields.push("description = ?");
          args.push(description ? description.trim() : null);
        }

        if ((realtime_websocket_enabled !== undefined && typeof realtime_websocket_enabled !== 'boolean') ||
            (keep_login_on_network_error !== undefined && typeof keep_login_on_network_error !== 'boolean')) {
          return errorResponse('Realtime policy fields must be booleans', 400);
        }
        if (realtime_websocket_enabled !== undefined) {
          fields.push('realtime_websocket_enabled = ?');
          args.push(realtime_websocket_enabled ? 1 : 0);
        }
        if (keep_login_on_network_error !== undefined) {
          fields.push('keep_login_on_network_error = ?');
          args.push(keep_login_on_network_error ? 1 : 0);
        }

        const policyFieldsProvided =
          device_lease_seconds !== undefined ||
          ping_interval_seconds !== undefined ||
          offline_grace_seconds !== undefined;
        if (policyFieldsProvided) {
          const current = await db.execute({
            sql: "SELECT device_lease_seconds, ping_interval_seconds, offline_grace_seconds FROM apps WHERE id = ? LIMIT 1",
            args: [appId],
          });
          if (current.rows.length === 0) {
            return errorResponse("App not found", 404);
          }

          const policy = {
            device_lease_seconds:
              device_lease_seconds !== undefined
                ? device_lease_seconds
                : Number(current.rows[0].device_lease_seconds),
            ping_interval_seconds:
              ping_interval_seconds !== undefined
                ? ping_interval_seconds
                : Number(current.rows[0].ping_interval_seconds),
            offline_grace_seconds:
              offline_grace_seconds !== undefined
                ? offline_grace_seconds
                : Number(current.rows[0].offline_grace_seconds),
          };
          if (!isValidAppLicensePolicy(policy)) {
            return errorResponse(
              "Device lease must exceed heartbeat interval, offline grace, and heartbeat timeout; interval must be 60-1200 seconds and grace 0-3600 seconds",
              400,
            );
          }

          if (device_lease_seconds !== undefined) {
            fields.push("device_lease_seconds = ?");
            args.push(device_lease_seconds);
          }
          if (ping_interval_seconds !== undefined) {
            fields.push("ping_interval_seconds = ?");
            args.push(ping_interval_seconds);
          }
          if (offline_grace_seconds !== undefined) {
            fields.push("offline_grace_seconds = ?");
            args.push(offline_grace_seconds);
          }
        }

        if (fields.length === 0) {
          return errorResponse("No fields to update", 400);
        }

        fields.push("updated_at = ?");
        args.push(Date.now());
        args.push(appId);

        await db.execute({
          sql: `UPDATE apps SET ${fields.join(", ")} WHERE id = ?`,
          args,
        });

        return jsonResponse({ success: true });
      }

      // DELETE /apps/:id
      if (method === "DELETE") {
        const appId = normalizedPath.replace("/apps/", "");
        await db.execute({
          sql: "UPDATE licenses SET app_id = NULL WHERE app_id = ?",
          args: [appId],
        });
        await db.execute({
          sql: "DELETE FROM apps WHERE id = ?",
          args: [appId],
        });
        return jsonResponse({ success: true, message: "Application deleted" });
      }
    }

    if (normalizedPath === "/apps/bulk-action" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const action = body.action;
      const ids = body.ids || body.app_ids;
      if (!action || !Array.isArray(ids) || ids.length === 0) {
        return errorResponse("Invalid bulk action payload");
      }

      const placeholders = ids.map(() => "?").join(",");
      const now = Date.now();
      if (action === "delete") {
        await db.execute({
          sql: `UPDATE licenses SET app_id = NULL WHERE app_id IN (${placeholders})`,
          args: ids,
        });
        await db.execute({
          sql: `DELETE FROM apps WHERE id IN (${placeholders})`,
          args: ids,
        });
      } else if (action === "deactivate") {
        await db.execute({
          sql: `UPDATE apps SET status = 'inactive', updated_at = ? WHERE id IN (${placeholders})`,
          args: [now, ...ids],
        });
      } else if (action === "activate") {
        await db.execute({
          sql: `UPDATE apps SET status = 'active', updated_at = ? WHERE id IN (${placeholders})`,
          args: [now, ...ids],
        });
      }

      return jsonResponse({
        success: true,
        affected: ids.length,
        modified: ids.length,
      });
    }

    // -----------------------------------------------------------------
    // LICENSES MANAGEMENT
    // -----------------------------------------------------------------

    // LG-01A: Groups are admin labels; archive never deletes assigned licenses.
    if (normalizedPath === "/license-groups" || normalizedPath.startsWith("/license-groups/")) {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      if (normalizedPath === "/license-groups" && method === "GET") {
        const groups = await db.execute({
          sql: "SELECT g.id, g.name, g.created_at, g.updated_at, g.archived_at, COUNT(l.id) AS license_count "
             + "FROM license_groups g LEFT JOIN licenses l ON l.group_id = g.id "
             + "GROUP BY g.id, g.name, g.created_at, g.updated_at, g.archived_at "
             + "ORDER BY CASE WHEN g.archived_at IS NULL THEN 0 ELSE 1 END, g.name, g.id",
        });
        return jsonResponse({ groups: groups.rows }, 200, { "Cache-Control": "private, no-store" });
      }

      const groupName = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
      if ((method === "POST" || method === "PATCH") &&
          (!groupName || groupName.length > 80 || /[\u0000-\u001f\u007f]/.test(groupName))) {
        return errorResponse("Group name must be 1–80 printable characters", 400);
      }

      if (normalizedPath === "/license-groups" && method === "POST") {
        const nameKey = groupName.toLowerCase();
        const duplicate = await db.execute({ sql: "SELECT id FROM license_groups WHERE name_key = ? LIMIT 1", args: [nameKey] });
        if (duplicate.rows.length) return errorResponse("Group name already exists", 409);
        const now = Date.now();
        const group = { id: "grp_" + crypto.randomBytes(12).toString("hex"), name: groupName,
          archived_at: null, created_at: now, updated_at: now, license_count: 0 };
        try {
          await db.execute({
            sql: "INSERT INTO license_groups (id, name, name_key, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, NULL)",
            args: [group.id, group.name, nameKey, now, now],
          });
        } catch (error: any) {
          if (/unique|duplicate/i.test(String(error?.message))) return errorResponse("Group name already exists", 409);
          throw error;
        }
        return jsonResponse({ success: true, group }, 201);
      }

      const id = normalizedPath.startsWith("/license-groups/") ? normalizedPath.slice("/license-groups/".length) : "";
      if (!/^grp_[a-f0-9]{24}$/.test(id)) return errorResponse("Group not found", 404);
      const found = await db.execute({ sql: "SELECT id, archived_at FROM license_groups WHERE id = ?", args: [id] });
      if (!found.rows.length) return errorResponse("Group not found", 404);

      if (method === "PATCH") {
        if (found.rows[0].archived_at !== null) return errorResponse("Archived group cannot be renamed", 409);
        const nameKey = groupName.toLowerCase();
        const duplicate = await db.execute({
          sql: "SELECT id FROM license_groups WHERE name_key = ? AND id <> ? LIMIT 1",
          args: [nameKey, id],
        });
        if (duplicate.rows.length) return errorResponse("Group name already exists", 409);
        try {
          await db.execute({
            sql: "UPDATE license_groups SET name = ?, name_key = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
            args: [groupName, nameKey, Date.now(), id],
          });
        } catch (error: any) {
          if (/unique|duplicate/i.test(String(error?.message))) return errorResponse("Group name already exists", 409);
          throw error;
        }
        return jsonResponse({ success: true });
      }
      if (method === "DELETE") {
        const now = Date.now();
        await db.execute({ sql: "UPDATE license_groups SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL", args: [now, now, id] });
        return jsonResponse({ success: true });
      }
      return errorResponse("Method not allowed", 405);
    }
    if (normalizedPath === "/licenses" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const status = url.searchParams.get("status");
      const appId = url.searchParams.get("app_id");
      const tier = url.searchParams.get("tier");
      const groupId = url.searchParams.get("group_id");
      const search = url.searchParams.get("search");
      const limit = Number(url.searchParams.get("limit") || "50");
      const offset = Number(url.searchParams.get("offset") || "0");

      let sql = `
        SELECT l.*, a.display_name as app_name, a.app_slug as app_slug,
               g.name as group_name,
               (SELECT COUNT(*) FROM devices d WHERE d.license_id = l.id AND d.status = 'active') as bound_devices_count
        FROM licenses l
        LEFT JOIN apps a ON l.app_id = a.id
        LEFT JOIN license_groups g ON l.group_id = g.id
        WHERE 1=1
      `;
      const args: any[] = [];

      if (status && status !== "all") {
        sql += " AND l.status = ?";
        args.push(status);
      }
      if (tier && tier !== "all") {
        sql += " AND l.tier = ?";
        args.push(tier);
      }
      if (appId && appId !== "all") {
        if (appId === "global") {
          sql += " AND l.app_id IS NULL";
        } else {
          sql += " AND l.app_id = ?";
          args.push(appId);
        }
      }
      if (search && search.trim()) {
        sql +=
          " AND (l.key LIKE ? OR l.customer_name LIKE ? OR l.customer_email LIKE ? OR l.pin LIKE ?)";
        const query = `%${search.trim()}%`;
        args.push(query, query, query, query);
      }

      if (groupId && groupId !== "all") {
        if (groupId === "unassigned") sql += " AND l.group_id IS NULL";
        else { sql += " AND l.group_id = ?"; args.push(groupId); }
      }

      sql += " ORDER BY l.created_at DESC LIMIT ? OFFSET ?";
      args.push(limit, offset);

      // Count total
      let countSql = `SELECT COUNT(*) as total FROM licenses l WHERE 1=1`;
      const countArgs: any[] = [];
      if (status && status !== "all") {
        countSql += " AND l.status = ?";
        countArgs.push(status);
      }
      if (tier && tier !== "all") {
        countSql += " AND l.tier = ?";
        countArgs.push(tier);
      }
      if (appId && appId !== "all") {
        if (appId === "global") {
          countSql += " AND l.app_id IS NULL";
        } else {
          countSql += " AND l.app_id = ?";
          countArgs.push(appId);
        }
      }
      if (search && search.trim()) {
        countSql +=
          " AND (l.key LIKE ? OR l.customer_name LIKE ? OR l.customer_email LIKE ? OR l.pin LIKE ?)";
        const query = `%${search.trim()}%`;
        countArgs.push(query, query, query, query);
      }

      if (groupId && groupId !== "all") {
        if (groupId === "unassigned") countSql += " AND l.group_id IS NULL";
        else { countSql += " AND l.group_id = ?"; countArgs.push(groupId); }
      }

      const [result, countRes] = await Promise.all([
        db.execute({ sql, args }),
        db.execute({ sql: countSql, args: countArgs }),
      ]);
      const total = Number(countRes.rows[0]?.total || 0);

      return jsonResponse({
        licenses: result.rows,
        total,
        limit,
        offset,
      });
    }

    if (normalizedPath === "/licenses" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const {
        key,
        tier = "Standard",
        app_id,
        device_limit = 1,
        validity_type = "lifetime",
        validity_value = 0,
        customer_name,
        customer_email,
        notes,
        metadata_json,
        pin,
      } = body;

      const finalKey = key
        ? key.trim().toUpperCase()
        : generateLicenseKey(body.prefix || "VCON");
      const finalPin =
        pin && pin.toString().length === 4
          ? pin.toString()
          : generateLicensePin();
      const now = Date.now();
      const id = "lic_" + crypto.randomBytes(8).toString("hex");

      await db.execute({
        sql: `INSERT INTO licenses (id, key, status, tier, app_id, device_limit, validity_type, validity_value, created_at, customer_name, customer_email, notes, metadata_json, pin)
              VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          id,
          finalKey,
          tier,
          app_id || null,
          Number(device_limit),
          validity_type,
          Number(validity_value),
          now,
          customer_name || null,
          customer_email || null,
          notes || null,
          metadata_json ? JSON.stringify(metadata_json) : null,
          finalPin,
        ],
      });

      const createdLicense = {
        id,
        key: finalKey,
        pin: finalPin,
        status: "active",
        tier,
        app_id: app_id || null,
        device_limit: Number(device_limit),
        validity_type,
        validity_value: Number(validity_value),
        created_at: now,
        customer_name: customer_name || null,
        customer_email: customer_email || null,
        bound_devices_count: 0,
      };

      return jsonResponse({
        success: true,
        license: createdLicense,
        ...createdLicense,
      });
    }

    if (normalizedPath === "/licenses/bulk" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const {
        count = 10,
        prefix = "VCON",
        tier = "Standard",
        app_id,
        device_limit = 1,
        validity_type = "lifetime",
        validity_value = 0,
        notes,
        pin,
        group_id = null,
        backupToR2 = false,
      } = body;

      // Validate the optional group before creating ANY license or backup.
      if (group_id !== null && (typeof group_id !== "string" || !/^grp_[a-f0-9]{24}$/.test(group_id)))
        return errorResponse("Invalid license group", 400);
      if (group_id !== null) {
        const existing = await db.execute({ sql: "SELECT id FROM license_groups WHERE id = ? AND archived_at IS NULL", args: [group_id] });
        if (!existing.rows.length) return errorResponse("Active license group not found", 400);
      }

      const numCount = Math.min(Math.max(1, Number(count)), 2000);
      const backupRequested = Boolean(body.backupToStorage ?? backupToR2);
      const backupStorage = backupRequested ? await loadStorage(db, { runtime: "cloudflare", env }) : null;
      if (backupStorage && !backupStorage.privateBackupsConfigured) {
        return errorResponse("Configure private backup storage before generating a backup", 400);
      }
      const batchPin =
        pin && pin.toString().length === 4
          ? pin.toString()
          : generateLicensePin();
      const now = Date.now();
      const createdLicenses: any[] = [];
      const generatedKeys: string[] = [];
      const statements: any[] = [];

      let csvContent =
        "key,pin,tier,app_id,device_limit,validity_type,validity_value,created_at,notes\n";

      for (let i = 0; i < numCount; i++) {
        const id = "lic_" + crypto.randomBytes(8).toString("hex");
        const key = generateLicenseKey(prefix);
        generatedKeys.push(key);

        if (group_id) {
          statements.push({
            sql: "INSERT INTO licenses (id, key, status, tier, app_id, device_limit, validity_type, validity_value, created_at, notes, pin, group_id) "
               + "VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            args: [id, key, tier, app_id ? app_id.trim() : null, Number(device_limit),
              validity_type, Number(validity_value), now, notes || null, batchPin, group_id],
          });
        } else {
        statements.push({
          sql: `INSERT INTO licenses (id, key, status, tier, app_id, device_limit, validity_type, validity_value, created_at, notes, pin)
                VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            id,
            key,
            tier,
            app_id ? app_id.trim() : null,
            Number(device_limit),
            validity_type,
            Number(validity_value),
            now,
            notes || null,
            batchPin,
          ],
        });


        }

        csvContent += `"${key}","${batchPin}","${tier}","${app_id || "GLOBAL"}",${Number(device_limit)},"${validity_type}",${Number(validity_value)},"${new Date(now).toISOString()}","${notes || ""}"\n`;

        createdLicenses.push({
          id,
          key,
          pin: batchPin,
          tier,
          app_id: app_id || null,
          device_limit: Number(device_limit),
          validity_type,
          validity_value: Number(validity_value),
          created_at: now,
        });
      }

      // Execute in chunked batches (200 statements per chunk) for safe, high-speed execution
      for (let i = 0; i < statements.length; i += 200) {
        await db.batch(statements.slice(i, i + 200));
      }

      let r2UploadResult: Awaited<ReturnType<typeof saveBackup>> | null = null;
      let backupError: ReturnType<typeof backupFailure> | null = null;
      if (backupStorage) {
        try { r2UploadResult = await saveBackup(db, backupStorage, csvContent, numCount, now); }
        catch (error) { backupError = backupFailure(error); }
      }

      return jsonResponse({
        success: true,
        count: numCount,
        pin: batchPin,
        keys: generatedKeys,
        csv: csvContent,
        licenses: createdLicenses,
        r2Backup: r2UploadResult,
        backup: r2UploadResult,
        backupError,
      }, 200, privateBackupHeaders);
    }

    if (normalizedPath === "/licenses/bulk-action" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const action = body.action;
      const ids = body.ids || body.license_ids;
      if (!action || !Array.isArray(ids) || ids.length === 0) {
        return errorResponse("Invalid bulk action payload");
      }

      const placeholders = ids.map(() => "?").join(",");

      if (action === "delete") {
        await db.execute({
          sql: `DELETE FROM devices WHERE license_id IN (${placeholders})`,
          args: ids,
        });
        await db.execute({
          sql: `DELETE FROM licenses WHERE id IN (${placeholders})`,
          args: ids,
        });
      } else if (action === "reset") {
        await db.execute({
          sql: `DELETE FROM devices WHERE license_id IN (${placeholders})`,
          args: ids,
        });
      } else if (["activate", "suspend", "revoke"].includes(action)) {
        const statusMap: Record<string, string> = {
          activate: "active",
          suspend: "suspended",
          revoke: "revoked",
        };
        const newStatus = statusMap[action];
        await db.execute({
          sql: `UPDATE licenses SET status = ? WHERE id IN (${placeholders})`,
          args: [newStatus, ...ids],
        });
      } else if (action === "extend" && body.extendDays) {
        const extraMs = Number(body.extendDays) * 86400 * 1000;
        await db.execute({
          sql: `UPDATE licenses
                SET expires_at = CASE
                  WHEN expires_at IS NULL THEN ${Date.now() + extraMs}
                  ELSE expires_at + ${extraMs}
                END
                WHERE id IN (${placeholders})`,
          args: ids,
        });
      }

      return jsonResponse({
        success: true,
        affected: ids.length,
        modified: ids.length,
      });
    }

    if (
      normalizedPath.startsWith("/licenses/") &&
      !normalizedPath.includes("/devices") &&
      normalizedPath !== "/licenses/bulk-action" &&
      normalizedPath !== "/licenses/bulk"
    ) {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const licenseId = normalizedPath.replace("/licenses/", "");

      if (method === "PATCH") {
        const {
          status,
          tier,
          app_id,
          device_limit,
          expires_at,
          notes,
          customer_name,
          customer_email,
        } = body;
        const fields: string[] = [];
        const args: any[] = [];

        if (status !== undefined) {
          fields.push("status = ?");
          args.push(status);
        }
        if (tier !== undefined) {
          fields.push("tier = ?");
          args.push(tier);
        }
        if (app_id !== undefined) {
          fields.push("app_id = ?");
          args.push(app_id ? app_id.trim() : null);
        }
        if (device_limit !== undefined) {
          fields.push("device_limit = ?");
          args.push(Number(device_limit));
        }
        if (expires_at !== undefined) {
          fields.push("expires_at = ?");
          args.push(expires_at ? Number(expires_at) : null);
        }
        if (notes !== undefined) {
          fields.push("notes = ?");
          args.push(notes);
        }
        if (customer_name !== undefined) {
          fields.push("customer_name = ?");
          args.push(customer_name);
        }
        if (customer_email !== undefined) {
          fields.push("customer_email = ?");
          args.push(customer_email);
        }
        if (body.pin !== undefined) {
          fields.push("pin = ?");
          args.push(body.pin ? String(body.pin).trim() : null);
        }

        if (fields.length === 0) {
          return errorResponse("No fields to update", 400);
        }

        args.push(licenseId);
        await db.execute({
          sql: `UPDATE licenses SET ${fields.join(", ")} WHERE id = ?`,
          args,
        });

        return jsonResponse({ success: true });
      }

      if (method === "DELETE") {
        await db.execute({
          sql: "DELETE FROM devices WHERE license_id = ?",
          args: [licenseId],
        });
        await db.execute({
          sql: "DELETE FROM licenses WHERE id = ?",
          args: [licenseId],
        });
        return jsonResponse({ success: true, message: "License deleted" });
      }
    }

    if (normalizedPath.startsWith("/licenses/") &&
        normalizedPath.endsWith("/device-stats") && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized) return errorResponse(auth.error || "Unauthorized", auth.status || 401);
      const licenseId = normalizedPath.slice("/licenses/".length, -"/device-stats".length);
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(licenseId)) return errorResponse("Invalid license", 400);
      return jsonResponse({ devices: await getLicenseDeviceStats(db, licenseId) }, 200, { "Cache-Control": "no-store" });
    }

    if (
      normalizedPath.includes("/devices") &&
      normalizedPath.startsWith("/licenses/")
    ) {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const licId = normalizedPath.split("/")[2];

      if (method === "GET") {
        const devices = await db.execute({
          sql: "SELECT * FROM devices WHERE license_id = ? ORDER BY first_bound_at DESC",
          args: [licId],
        });
        return jsonResponse({ devices: devices.rows });
      }

      if (method === "DELETE") {
        await db.execute({
          sql: `UPDATE devices SET status = 'logged_out' WHERE license_id = ?`,
          args: [licId],
        });
        await db.execute({
          sql: "DELETE FROM devices WHERE license_id = ?",
          args: [licId],
        });
        return jsonResponse({
          success: true,
          message: "All devices disconnected and reset",
        });
      }
    }

    // -----------------------------------------------------------------
    // DEVICES TAB
    // -----------------------------------------------------------------
    if (normalizedPath === "/devices" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const search = url.searchParams.get("search");
      const limit = Number(url.searchParams.get("limit") || "50");
      const offset = Number(url.searchParams.get("offset") || "0");

      let query = `
        SELECT d.*, l.key as license_key, l.tier as license_tier, l.status as license_status, l.customer_name,
               a.display_name as app_name, a.app_slug as app_slug
        FROM devices d
        JOIN licenses l ON d.license_id = l.id
        LEFT JOIN apps a ON l.app_id = a.id
        WHERE 1=1
      `;
      const args: any[] = [];
      if (search && search.trim()) {
        query += ` AND (d.hwid LIKE ? OR d.device_name LIKE ? OR d.ip_address LIKE ? OR l.key LIKE ?)`;
        const term = `%${search.trim()}%`;
        args.push(term, term, term, term);
      }
      query += ` ORDER BY d.last_ping_at DESC LIMIT ? OFFSET ?`;
      args.push(limit, offset);

      let countSql = `
        SELECT COUNT(*) as total
        FROM devices d
        JOIN licenses l ON d.license_id = l.id
        WHERE 1=1
      `;
      const countArgs: any[] = [];
      if (search && search.trim()) {
        countSql += ` AND (d.hwid LIKE ? OR d.device_name LIKE ? OR d.ip_address LIKE ? OR l.key LIKE ?)`;
        const term = `%${search.trim()}%`;
        countArgs.push(term, term, term, term);
      }

      const [result, countRes] = await Promise.all([
        db.execute({ sql: query, args }),
        db.execute({ sql: countSql, args: countArgs }),
      ]);

      return jsonResponse({
        devices: result.rows,
        total: Number(countRes.rows[0].total || 0),
      });
    }

    if (normalizedPath.startsWith("/devices/") && method === "DELETE") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const devId = normalizedPath.replace("/devices/", "");
      await db.execute({
        sql: "DELETE FROM devices WHERE id = ?",
        args: [devId],
      });
      return jsonResponse({
        success: true,
        message: "Device unbind completed",
      });
    }

    // -----------------------------------------------------------------
    // USER SELF-SERVICE PUBLIC PORTAL ENDPOINTS
    // -----------------------------------------------------------------
    // 1. Quick Check (ONLY 3 INFO: status, device_limit, active_device_count)
    if (
      (normalizedPath === "/v1/user/license/check" ||
        normalizedPath === "/user/license/check") &&
      method === "POST"
    ) {
      const { license_key } = body;
      if (!license_key || !license_key.trim())
        return errorResponse("License key is required");
      if (!(await isPublicAccessEnabled(db, "allowPublicCheck"))) {
        return errorResponse("Public license check is disabled.", 403);
      }

      const result = await db.execute({
        sql: `SELECT id, status, device_limit,
              (SELECT COUNT(*) FROM devices d WHERE d.license_id = l.id AND d.status = 'active') as active_devices
              FROM licenses l WHERE l.key = ? LIMIT 1`,
        args: [license_key.trim().toUpperCase()],
      });

      if (result.rows.length === 0) {
        return errorResponse("License key not found or invalid.", 404);
      }

      const lic = result.rows[0];
      return jsonResponse({
        status: lic.status as string,
        device_limit: Number(lic.device_limit),
        active_device_count: Number(lic.active_devices || 0),
      });
    }

    // 2. Control Open (Requires License Key & 4-Digit PIN)
    if (
      (normalizedPath === "/v1/user/control/open" ||
        normalizedPath === "/user/control/open") &&
      method === "POST"
    ) {
      const { license_key, pin } = body;
      if (!license_key || !license_key.trim())
        return errorResponse("License key required");
      if (!pin || pin.toString().length !== 4)
        return errorResponse("4-digit PIN required");

      const rateLimit = await getUserControlPinRateLimit(db, license_key, ip);
      if (rateLimit.blocked) {
        return jsonResponse(
          { error: "Too many incorrect PIN attempts. Try again later." },
          429,
          { "Retry-After": String(rateLimit.retryAfterSeconds) },
        );
      }

      const result = await db.execute({
        sql: `SELECT l.*, a.display_name as app_name,
              (SELECT COUNT(*) FROM devices d WHERE d.license_id = l.id AND d.status = 'active') as active_devices
              FROM licenses l
              LEFT JOIN apps a ON l.app_id = a.id
              WHERE l.key = ? LIMIT 1`,
        args: [license_key.trim().toUpperCase()],
      });

      if (result.rows.length === 0)
        return errorResponse("License not found", 404);

      const lic = result.rows[0];
      if (!lic.pin || String(lic.pin).trim() !== String(pin).trim()) {
        const updatedRateLimit = await recordFailedUserControlPinAttempt(
          db,
          license_key,
          ip,
        );
        if (updatedRateLimit.blocked) {
          return jsonResponse(
            { error: "Too many incorrect PIN attempts. Try again later." },
            429,
            { "Retry-After": String(updatedRateLimit.retryAfterSeconds) },
          );
        }
        return errorResponse("Invalid Security PIN. Access denied.", 401);
      }

      const finalRateLimitCheck = await getUserControlPinRateLimit(
        db,
        license_key,
        ip,
      );
      if (finalRateLimitCheck.blocked) {
        return jsonResponse(
          { error: "Too many incorrect PIN attempts. Try again later." },
          429,
          { "Retry-After": String(finalRateLimitCheck.retryAfterSeconds) },
        );
      }
      await clearUserControlPinAttempts(db, license_key, ip);
      const now = Date.now();
      let currentStatus = lic.status as string;
      if (
        lic.expires_at &&
        now > Number(lic.expires_at) &&
        currentStatus === "active"
      ) {
        currentStatus = "expired";
        await db.execute({
          sql: "UPDATE licenses SET status = 'expired' WHERE id = ?",
          args: [lic.id as string],
        });
      }

      const devicesResult = await db.execute({
        sql: `SELECT id, hwid, device_name, os_info, ip_address, first_bound_at, last_ping_at, status
              FROM devices WHERE license_id = ? AND status = 'active'
              ORDER BY last_ping_at DESC, first_bound_at DESC`,
        args: [lic.id as string],
      });

      return jsonResponse({
        license: {
          id: lic.id,
          key: lic.key,
          status: currentStatus,
          tier: lic.tier,
          app_name: lic.app_name || null,
          app_slug: lic.app_slug || (lic.app_id ? "app" : "global"),
          device_limit: Number(lic.device_limit),
          validity_type: lic.validity_type,
          validity_value: Number(lic.validity_value),
          created_at: Number(lic.created_at),
          activated_at: lic.activated_at ? Number(lic.activated_at) : null,
          expires_at: lic.expires_at ? Number(lic.expires_at) : null,
          customer_name: lic.customer_name || null,
          customer_email: lic.customer_email || null,
          bound_devices_count: devicesResult.rows.length,
        },
        devices: devicesResult.rows,
      });
    }

    // 3. User Self-Service Device Reset (Requires License Key & 4-Digit PIN)
    if (
      (normalizedPath === "/v1/user/control/reset" ||
        normalizedPath === "/user/control/reset") &&
      method === "POST"
    ) {
      const { license_key, pin } = body;
      if (!license_key || !license_key.trim())
        return errorResponse("License key required");
      if (!pin || pin.toString().length !== 4)
        return errorResponse("4-digit PIN required");
      if (!(await isPublicAccessEnabled(db, "allowPublicReset"))) {
        return errorResponse("Self-service device reset is disabled.", 403);
      }

      const rateLimit = await getUserControlPinRateLimit(db, license_key, ip);
      if (rateLimit.blocked) {
        return jsonResponse(
          { error: "Too many incorrect PIN attempts. Try again later." },
          429,
          { "Retry-After": String(rateLimit.retryAfterSeconds) },
        );
      }

      const result = await db.execute({
        sql: "SELECT id, pin FROM licenses WHERE key = ? LIMIT 1",
        args: [license_key.trim().toUpperCase()],
      });

      if (result.rows.length === 0)
        return errorResponse("License not found", 404);

      const lic = result.rows[0];
      if (!lic.pin || String(lic.pin).trim() !== String(pin).trim()) {
        const updatedRateLimit = await recordFailedUserControlPinAttempt(
          db,
          license_key,
          ip,
        );
        if (updatedRateLimit.blocked) {
          return jsonResponse(
            { error: "Too many incorrect PIN attempts. Try again later." },
            429,
            { "Retry-After": String(updatedRateLimit.retryAfterSeconds) },
          );
        }
        return errorResponse("Invalid Security PIN. Reset unauthorized.", 401);
      }

      const finalRateLimitCheck = await getUserControlPinRateLimit(
        db,
        license_key,
        ip,
      );
      if (finalRateLimitCheck.blocked) {
        return jsonResponse(
          { error: "Too many incorrect PIN attempts. Try again later." },
          429,
          { "Retry-After": String(finalRateLimitCheck.retryAfterSeconds) },
        );
      }
      await clearUserControlPinAttempts(db, license_key, ip);
      // Self-service may free active slots but must never erase admin blocks.
      await db.execute({
        sql: "UPDATE devices SET status = 'logged_out', last_ping_at = ? WHERE license_id = ? AND status = 'active'",
        args: [Date.now(), lic.id as string],
      });
      await db.execute({
        sql: "DELETE FROM devices WHERE license_id = ? AND status != 'blocked'",
        args: [lic.id as string],
      });

      return jsonResponse({
        success: true,
        message:
          "All bound devices successfully reset. You may now activate this license on a fresh device.",
      });
    }

    // -----------------------------------------------------------------
    // CRYPTOGRAPHIC VALIDATION & CLIENT SDK APIS
    // -----------------------------------------------------------------
    if (normalizedPath === "/v1/public-key" && method === "GET") {
      const configRes = await db.execute(
        "SELECT ed25519_public_key FROM admin_config LIMIT 1",
      );
      if (configRes.rows.length === 0)
        return errorResponse("Server not initialized", 503);

      const pubKey = configRes.rows[0].ed25519_public_key as string;
      const isRsa = pubKey.includes("RSA") || pubKey.length > 300;

      return jsonResponse({
        algorithm: isRsa ? "RSA-2048" : "Ed25519",
        format: "spki-pem",
        publicKeyPem: pubKey,
        serverTime: Date.now(),
      });
    }

    if (normalizedPath === "/v1/device/stats" && method === "POST") {
      const token = request.headers.get("authorization");
      const bearer = token?.startsWith("Bearer ") ? token.slice(7) : null;
      if (!allowDeviceStatsIp(request.headers.get("cf-connecting-ip") || "unknown"))
        return jsonResponse({ code: "STATS_RATE_LIMITED" }, 429);
      if (Number(request.headers.get("content-length") || 0) > 4608)
        return jsonResponse({ code: "STATS_TOO_LARGE" }, 413);
      try {
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).length !== 1 || !Object.hasOwn(body, "stats"))
          return jsonResponse({ code: "INVALID_STATS" }, 400);
        await acceptDeviceStats(db, bearer, body.stats);
        return jsonResponse({ code: "STATS_ACCEPTED" }, 202, { "Cache-Control": "no-store" });
      } catch (error) {
        if (error instanceof DeviceStatsError) return jsonResponse({ code: error.code }, error.status);
        return jsonResponse({ code: "STATS_UNAVAILABLE" }, 503);
      }
    }

    if (normalizedPath === "/v1/license/validate" && method === "POST") {
      validationStage = "request_validation";
      const {
        license_key,
        hwid,
        app_name,
        device_name = "Unknown",
        os_info = "Generic-OS",
        client_version,
        nonce,
      } = body;
      if (!license_key || !hwid)
        return errorResponse("Missing license_key or hwid");

      const cleanKey = license_key.trim().toUpperCase();
      const cleanHwid = hwid.trim();
      if (!cleanHwid) return errorResponse("Missing license_key or hwid");
      const requestNonce = body.nonce;
      if (requestNonce !== undefined && (typeof requestNonce !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(requestNonce))) {
        return errorResponse("Invalid validation request", 400);
      }
      const now = Date.now();

      // 1. Fetch server keys for signing
      validationStage = "signing_key_lookup";
      const configRes = await db.execute(
        "SELECT ed25519_private_key, ed25519_public_key FROM admin_config LIMIT 1",
      );
      if (configRes.rows.length === 0)
        return errorResponse("Server not initialized", 503);
      const privKey = configRes.rows[0].ed25519_private_key as string;
      const pubKey = configRes.rows[0].ed25519_public_key as string;

      // 2. Multi-App Scope Check if app_name is provided
      let matchedApp: any = null;
      if (app_name && typeof app_name === "string" && app_name.trim()) {
        const sanitizedSlug = app_name.trim().toLowerCase();
        validationStage = "app_lookup";
        const appResult = await db.execute({
          sql: "SELECT * FROM apps WHERE app_slug = ? OR id = ? LIMIT 1",
          args: [sanitizedSlug, app_name.trim()],
        });

        if (appResult.rows.length === 0) {
          validationStage = "validation_audit_log";
          await db.execute({
            sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                  VALUES (?, ?, ?, ?, ?, 'reject', 403, 'Application not registered on server', ?)`,
            args: [
              "log_" + crypto.randomBytes(6).toString("hex"),
              cleanKey,
              sanitizedSlug,
              cleanHwid,
              ip,
              now,
            ],
          });
          return jsonResponse(
            {
              valid: false,
              code: "APP_NOT_FOUND",
              message: `Application "${app_name}" is not registered on license server`,
            },
            403,
          );
        }

        matchedApp = appResult.rows[0];

        if (matchedApp.status !== "active") {
          validationStage = "validation_audit_log";
          await db.execute({
            sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                  VALUES (?, ?, ?, ?, ?, 'reject', 403, 'Application is inactive', ?)`,
            args: [
              "log_" + crypto.randomBytes(6).toString("hex"),
              cleanKey,
              matchedApp.app_slug,
              cleanHwid,
              ip,
              now,
            ],
          });
          return jsonResponse(
            {
              valid: false,
              code: "APP_INACTIVE",
              message: `Application "${matchedApp.display_name}" is currently disabled`,
            },
            403,
          );
        }

        const appVersion = body.app_version || client_version;
        if (matchedApp.min_version && !appVersion) {
          return jsonResponse(
            {
              valid: false,
              code: "APP_VERSION_REQUIRED",
              message: "Application version is required",
            },
            400,
          );
        }
        if (matchedApp.min_version && appVersion) {
          const isOutdated = (current: string, minRequired: string) => {
            const cParts = current.split(".").map((p) => parseInt(p) || 0);
            const mParts = minRequired.split(".").map((p) => parseInt(p) || 0);
            for (let i = 0; i < Math.max(cParts.length, mParts.length); i++) {
              const c = cParts[i] || 0;
              const m = mParts[i] || 0;
              if (c < m) return true;
              if (c > m) return false;
            }
            return false;
          };

          if (isOutdated(appVersion, matchedApp.min_version)) {
            validationStage = "validation_audit_log";
            await db.execute({
              sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                    VALUES (?, ?, ?, ?, ?, 'reject', 426, 'Application version outdated (${appVersion} < ${matchedApp.min_version})', ?)`,
              args: [
                "log_" + crypto.randomBytes(6).toString("hex"),
                cleanKey,
                matchedApp.app_slug,
                cleanHwid,
                ip,
                now,
              ],
            });
            return jsonResponse(
              {
                valid: false,
                code: "APP_VERSION_OUTDATED",
                message: `Update required. Client version: ${appVersion}, Minimum required: ${matchedApp.min_version}`,
                current_version: appVersion,
                min_version: matchedApp.min_version,
              },
              426,
            );
          }
        }
      }

      // 3. Fetch license record
      validationStage = "license_lookup";
      const licRes = await db.execute({
        sql: `SELECT l.*, a.status as app_status, a.app_slug, a.display_name
              FROM licenses l
              LEFT JOIN apps a ON l.app_id = a.id
              WHERE l.key = ? LIMIT 1`,
        args: [cleanKey],
      });

      if (licRes.rows.length === 0) {
        validationStage = "validation_audit_log";
        await db.execute({
          sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                VALUES (?, ?, ?, ?, ?, 'validate', 404, 'License key not found', ?)`,
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            cleanKey,
            matchedApp?.app_slug || null,
            cleanHwid,
            ip,
            now,
          ],
        });
        return jsonResponse(
          {
            valid: false,
            code: "KEY_NOT_FOUND",
            message: "License key not found",
          },
          404,
        );
      }

      const lic = licRes.rows[0];

      // 4. App Isolation / Scope check
      validationStage = "license_scope_check";
      if (lic.app_id) {
        if (!matchedApp || matchedApp.id !== lic.app_id) {
          validationStage = "validation_audit_log";
          await db.execute({
            sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                  VALUES (?, ?, ?, ?, ?, 'reject', 403, 'License key is not authorized for this app', ?)`,
            args: [
              "log_" + crypto.randomBytes(6).toString("hex"),
              cleanKey,
              matchedApp?.app_slug || null,
              cleanHwid,
              ip,
              now,
            ],
          });
          return jsonResponse(
            {
              valid: false,
              code: "LICENSE_APP_MISMATCH",
              message:
                "This license key is restricted to a different application",
            },
            403,
          );
        }
      }

      // 5. Status checks
      validationStage = "license_status_check";
      if (lic.status === "revoked") {
        validationStage = "validation_audit_log";
        await db.execute({
          sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                VALUES (?, ?, ?, ?, ?, 'reject', 403, 'License revoked by administrator', ?)`,
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            cleanKey,
            matchedApp?.app_slug || null,
            cleanHwid,
            ip,
            now,
          ],
        });
        return jsonResponse(
          {
            valid: false,
            code: "LICENSE_REVOKED",
            message: "License revoked by administrator",
          },
          403,
        );
      }
      if (lic.status === "suspended") {
        validationStage = "validation_audit_log";
        await db.execute({
          sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                VALUES (?, ?, ?, ?, ?, 'reject', 403, 'License temporarily suspended', ?)`,
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            cleanKey,
            matchedApp?.app_slug || null,
            cleanHwid,
            ip,
            now,
          ],
        });
        return jsonResponse(
          {
            valid: false,
            code: "LICENSE_SUSPENDED",
            message: "License temporarily suspended",
          },
          403,
        );
      }
      if (lic.status !== "active") {
        return jsonResponse(
          {
            valid: false,
            code: `LICENSE_${(lic.status as string).toUpperCase()}`,
            message: `License is currently ${lic.status}`,
          },
          403,
        );
      }

      // 6. Activate license if first activation & verify expiration
      let activatedAt = lic.activated_at ? Number(lic.activated_at) : null;
      let expiresAt = lic.expires_at ? Number(lic.expires_at) : null;
      if (!activatedAt) {
        activatedAt = now;
        const validityType = lic.validity_type as string;
        const validityValue = Number(lic.validity_value);

        if (validityType === "hourly" && validityValue > 0) {
          expiresAt = now + validityValue * 3600 * 1000;
        } else if (validityType === "daily" && validityValue > 0) {
          expiresAt = now + validityValue * 86400 * 1000;
        }
      }

      // Check expiry BEFORE device binding
      if (expiresAt && now > expiresAt) {
        validationStage = "license_expiry_update";
        await db.execute({
          sql: "UPDATE licenses SET status = 'expired' WHERE id = ?",
          args: [lic.id as string],
        });
        validationStage = "validation_audit_log";
        await db.execute({
          sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                VALUES (?, ?, ?, ?, ?, 'reject', 403, 'License expired', ?)`,
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            cleanKey,
            matchedApp?.app_slug || null,
            cleanHwid,
            ip,
            now,
          ],
        });
        return jsonResponse(
          {
            valid: false,
            code: "LICENSE_EXPIRED",
            message: "License has expired",
          },
          403,
        );
      }

      const deviceLimit = Number(lic.device_limit);
      validationStage = "device_lease_lookup";
      const deviceLeaseSeconds = await getDeviceLeaseSeconds(db, lic.app_id);
      validationStage = "device_binding";
      const binding = await bindDeviceWithinLimit({
        db,
        licenseId: lic.id as string,
        hwid: cleanHwid,
        deviceId: "dev_" + crypto.randomBytes(6).toString("hex"),
        deviceName: device_name,
        osInfo: os_info,
        ipAddress: ip,
        now,
        deviceLimit,
        deviceLeaseSeconds,
        rejectBlocked: true,
        activateLicense: true,
      });

      if (binding.status === "blocked") {
        return jsonResponse(
          {
            valid: false,
            code: "DEVICE_BLOCKED",
            message: "This machine is blocked",
          },
          403,
        );
      }

      if (binding.status === "limit") {
        const message = binding.existingDevice
          ? `Device limit reached (${binding.activeDevicesCount}/${deviceLimit})`
          : `Device limit exceeded (${binding.activeDevicesCount}/${deviceLimit})`;
        validationStage = "validation_audit_log";
        await db.execute({
          sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                VALUES (?, ?, ?, ?, ?, 'reject', 403, ?, ?)`,
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            cleanKey,
            matchedApp?.app_slug || null,
            cleanHwid,
            ip,
            message,
            now,
          ],
        });
        return jsonResponse(
          {
            valid: false,
            code: "DEVICE_LIMIT_REACHED",
            message: binding.existingDevice
              ? `Device limit reached (${binding.activeDevicesCount}/${deviceLimit}). License is currently active on another device.`
              : `Device limit reached. Max allowed devices: ${deviceLimit}`,
            activeDevicesCount: binding.activeDevicesCount,
            deviceLimit,
          },
          403,
        );
      }

      if (binding.activation) ({ activatedAt, expiresAt } = binding.activation);

      // 9. Sign payload with server private key
      const boundCount = binding.boundDevicesCount;

      const signedData: Record<string, unknown> = {
        valid: true,
        license_key: cleanKey,
        status: "active",
        tier: lic.tier || "Standard",
        app_slug: matchedApp ? matchedApp.app_slug : lic.app_slug || "global",
        app_name: matchedApp
          ? matchedApp.display_name
          : lic.display_name || app_name || "Global",
        app_id: lic.app_id || null,
        hwid: cleanHwid,
        device_name: device_name,
        device_limit: deviceLimit,
        bound_devices_count: boundCount,
        activated_at: activatedAt,
        expires_at: expiresAt,
        server_time: now,
        grace_period_hours: 72,
      };
      if (requestNonce !== undefined) {
        signedData.nonce = requestNonce;
        signedData.request_app = typeof app_name === "string" ? app_name.trim() : "";
      }

      if (requestNonce !== undefined && body.stats_capability_version === 1) {
        const dev = await db.execute({
          sql: "SELECT id FROM devices WHERE license_id = ? AND hwid = ? AND status = 'active' LIMIT 1",
          args: [lic.id as string, cleanHwid],
        });
        if (!dev.rows[0]?.id) return jsonResponse({ code: "STATS_DEVICE_UNAVAILABLE" }, 503);
        signedData.stats_capability = await issueDeviceStatsSession(db, String(dev.rows[0].id), now);
      }
      // Issue only after a valid bind, and include it inside the signed SDK payload.
      // last_ping_at is a durable one-use generation, advanced by every rebind.
      if (requestNonce !== undefined && body.logout_proof_version === 2) {
        const proofDevice = await db.execute({
          sql: "SELECT id, last_ping_at FROM devices WHERE license_id = ? AND hwid = ? AND status = 'active' LIMIT 1",
          args: [lic.id as string, cleanHwid],
        });
        const row = proofDevice.rows[0];
        if (!row?.id || !Number.isSafeInteger(Number(row.last_ping_at))) {
          return jsonResponse({ code: "LOGOUT_PROOF_UNAVAILABLE" }, 503);
        }
        const claims = {
          v: 2, purpose: "cf-device-logout", device: String(row.id),
          license: String(lic.id), hwid: cleanHwid,
          generation: Number(row.last_ping_at), expires: now + 3_600_000,
          nonce: crypto.randomBytes(16).toString("hex"),
        };
        const encoded = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
        const mac = crypto.createHmac("sha256", privKey)
          .update("licenx-cf-logout-v2:").update(encoded).digest("base64url");
        signedData.device_logout_proof = `lx2.${encoded}.${mac}`;
      }
      const canonicalPayload = canonicalJson(signedData);
      validationStage = "response_signing";
      const signature = await signPayloadForCloudflare(
        canonicalPayload,
        privKey,
      );

      // Audit log
      validationStage = "validation_audit_log";
      await db.execute({
        sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
              VALUES (?, ?, ?, ?, ?, 'validate', 200, 'Validated and signed successfully', ?)`,
        args: [
          "log_" + crypto.randomBytes(6).toString("hex"),
          cleanKey,
          matchedApp?.app_slug || null,
          cleanHwid,
          ip,
          now,
        ],
      });

      return jsonResponse({
        ...signedData,
        signature,
        public_key: pubKey,
      });
    }

    if (normalizedPath === "/v1/license/ping" && method === "POST") {
      const { license_key, hwid, nonce } = body;
      if (!license_key || !hwid)
        return errorResponse("Missing license_key or hwid");

      const cleanKey = license_key.trim().toUpperCase();
      const cleanHwid = hwid.trim();
      const now = Date.now();
      // Terminal decisions are authoritative to the Python SDK only when
      // signed with the exact request nonce and key/HWID/app binding.
      const deny = async (
        status: 403 | 404, code: string, legacy: Record<string, unknown> = {},
      ): Promise<Response> => {
        const response = { valid: false, code, ...legacy };
        if (typeof body.app_name !== "string" || typeof nonce !== "string" ||
            !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) return jsonResponse(response, status);
        const binding = crypto.createHash("sha256").update(canonicalJson({
          license_key: cleanKey, hwid, app_name: body.app_name,
        }), "utf8").digest("hex");
        const proof = { valid: false, code, nonce, request_binding: binding, server_time: now };
        try {
          const signing = await db.execute("SELECT ed25519_private_key FROM admin_config LIMIT 1");
          const key = signing.rows[0]?.ed25519_private_key;
          if (typeof key === "string" && key) {
            const signature = await signPayloadForCloudflare(canonicalJson(proof), key);
            return jsonResponse({ ...response, ...proof, signature }, status);
          }
        } catch { /* Missing key cannot turn an error into trusted proof. */ }
        return jsonResponse(response, status);
      };

      const licRes = await db.execute({
        sql: "SELECT id, status, expires_at, app_id, device_limit FROM licenses WHERE key = ? LIMIT 1",
        args: [cleanKey],
      });

      if (licRes.rows.length === 0)
        return deny(404, "NOT_FOUND", { message: "License not found" });

      const lic = licRes.rows[0];
      if (lic.status !== "active")
        return deny(403, "LICENSE_INACTIVE", { status: lic.status });

      if (lic.expires_at && now > Number(lic.expires_at)) {
        return deny(403, "LICENSE_EXPIRED", { status: "expired" });
      }

      if (lic.app_id) {
        const appState = await db.execute({ sql: "SELECT status FROM apps WHERE id = ? LIMIT 1", args: [lic.app_id] });
        if (!appState.rows.length || appState.rows[0].status !== "active") {
          return deny(403, !appState.rows.length ? "APP_NOT_FOUND" : "APP_INACTIVE");
        }
      }
      // Bind an explicitly named scoped heartbeat before any lease/capability mutation.
      const requestApp = body.app_name;
      if (requestApp !== undefined && (typeof requestApp !== "string" || !requestApp.trim())) {
        return errorResponse("Invalid app_name", 400);
      }
      const requestedId = typeof requestApp === "string" ? requestApp.trim() : "";
      const requestedSlug = requestedId.toLowerCase();
      const enforceScope = requestedId !== "" && Boolean(lic.app_id);
      if (enforceScope) {
        const matched = await db.execute({
          sql: "SELECT id FROM apps WHERE app_slug = ? OR id = ? LIMIT 1",
          args: [requestedSlug, requestedId],
        });
        if (!matched.rows.length || String(matched.rows[0].id) !== String(lic.app_id)) {
          return deny(403, "DEVICE_UNBOUND");
        }
      }
      const deviceLeaseSeconds = await getDeviceLeaseSeconds(db, lic.app_id);
      const staleBefore = now - deviceLeaseSeconds * 1000;
      const devCheck = await db.execute({
        sql: "SELECT id, status, last_ping_at FROM devices WHERE license_id = ? AND hwid = ? LIMIT 1",
        args: [lic.id as string, cleanHwid],
      });

      if (devCheck.rows.length === 0 || devCheck.rows[0].status !== "active") {
        return deny(403, "DEVICE_UNBOUND", {
          message: "Device binding was logged out or unlinked by administrator",
        });
      }

      const configRes = await db.execute(
        "SELECT ed25519_private_key FROM admin_config LIMIT 1",
      );
      if (!configRes.rows[0]?.ed25519_private_key)
        return errorResponse(SAFE_SERVER_ERROR, 503);

      // A stale active identity is recoverable, but may not steal a fresh slot.
      // Serialize with bind/logout; do not turn an outage into logged_out.
      let renewalTx: Awaited<ReturnType<typeof db.transaction>> | undefined;
      let renewedDevice: { id: string; generation: number } | undefined;
      try {
        renewalTx = await db.transaction("write");
        await renewalTx.lockLicense?.(String(lic.id));
        if (Number(devCheck.rows[0].last_ping_at) <= staleBefore && Number(lic.device_limit) !== -1) {
          const slots = await renewalTx.execute({
            sql: "SELECT COUNT(*) AS active_count FROM devices WHERE license_id = ? AND status = 'active' AND last_ping_at > ?",
            args: [lic.id as string, staleBefore],
          });
          if (Number(slots.rows[0]?.active_count || 0) >= Number(lic.device_limit)) {
            await renewalTx.rollback();
            return jsonResponse({ valid: false, code: "DEVICE_LEASE_SLOT_BUSY" }, 409);
          }
        }
        const renewed = await renewalTx.execute({
          sql: `UPDATE devices SET last_ping_at = CASE WHEN last_ping_at >= ? THEN last_ping_at + 1 ELSE ? END
                WHERE license_id = ? AND hwid = ? AND status = 'active'
                  AND EXISTS (
                    SELECT 1 FROM licenses l WHERE l.id = ? AND l.status = 'active'
                      AND (l.expires_at IS NULL OR l.expires_at > ?)
                    AND COALESCE(l.app_id, '') = ?
                      AND (l.app_id IS NULL OR EXISTS (
                        SELECT 1 FROM apps a WHERE a.id = l.app_id AND a.status = 'active'
                          AND (? = 0 OR a.app_slug = ? OR a.id = ?)
                      ))
                  ) RETURNING id, last_ping_at`,
          args: [now, now, lic.id as string, cleanHwid, lic.id as string, now, String(lic.app_id ?? ""), enforceScope ? 1 : 0, requestedSlug, requestedId],
        });
        if (renewed.rows.length !== 1 || String(renewed.rows[0].id) !== String(devCheck.rows[0].id)) {
          await renewalTx.rollback();
          return deny(403, "DEVICE_UNBOUND", { message: "Device binding is no longer active" });
        }
        renewedDevice = {
          id: String(renewed.rows[0].id), generation: Number(renewed.rows[0].last_ping_at),
        };
        await renewalTx.commit();
      } catch {
        try { await renewalTx?.rollback(); } catch { /* do not hide original failure */ }
        return errorResponse(SAFE_SERVER_ERROR, 503);
      } finally { renewalTx?.close(); }

      const signedData: Record<string, unknown> = {
        valid: true,
        status: "active",
        server_time: now,
        nonce: typeof nonce === "string" ? nonce : "",
      };
      if (body.stats_capability_version === 1 && typeof nonce === "string" &&
          /^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
        const bound = await db.execute({
          sql: "SELECT id FROM devices WHERE license_id = ? AND hwid = ? AND status = 'active' LIMIT 1",
          args: [licRes.rows[0].id as string, cleanHwid],
        });
        if (bound.rows[0]?.id) {
          const refreshed = await refreshDeviceStatsSession(db, String(bound.rows[0].id), body.stats_capability, now);
          if (refreshed) signedData.stats_capability = refreshed;
        }
      }
      if (body.logout_proof_version === 2 && typeof nonce === "string" &&
          /^[A-Za-z0-9_-]{16,128}$/.test(nonce) && renewedDevice) {
        const claims = {
          v: 2, purpose: "cf-device-logout", device: renewedDevice.id,
          license: String(lic.id), hwid: cleanHwid,
          generation: renewedDevice.generation, expires: now + 3_600_000,
          nonce: crypto.randomBytes(16).toString("hex"),
        };
        const encoded = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
        const mac = crypto.createHmac("sha256", configRes.rows[0].ed25519_private_key as string)
          .update("licenx-cf-logout-v2:").update(encoded).digest("base64url");
        signedData.device_logout_proof = `lx2.${encoded}.${mac}`;
      }
      const signature = await signPayloadForCloudflare(
        canonicalJson(signedData),
        configRes.rows[0].ed25519_private_key as string,
      );

      return jsonResponse({ ...signedData, signature });
    }

    if (normalizedPath === "/v2/license/logout" && method === "POST") {
      // Cross-worker proof verification uses the persisted device generation,
      // not an in-memory token map. A second use cannot match the same row.
      const authorization = request.headers.get("authorization");
      const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
      const parts = bearer.split(".");
      if (parts.length !== 3 || parts[0] !== "lx2" ||
          !/^[A-Za-z0-9_-]{1,2048}$/.test(parts[1] || "") ||
          !/^[A-Za-z0-9_-]{43}$/.test(parts[2] || "")) {
        return jsonResponse({ code: "INVALID_LOGOUT_PROOF" }, 403);
      }
      const signing = await db.execute("SELECT ed25519_private_key FROM admin_config LIMIT 1");
      const privateKey = signing.rows[0]?.ed25519_private_key;
      if (typeof privateKey !== "string" || !privateKey)
        return jsonResponse({ code: "INVALID_LOGOUT_PROOF" }, 403);
      const expected = crypto.createHmac("sha256", privateKey)
        .update("licenx-cf-logout-v2:").update(parts[1]).digest();
      const supplied = Buffer.from(parts[2], "base64url");
      if (supplied.length !== expected.length ||
          !crypto.timingSafeEqual(supplied, expected) ||
          parts[2] !== expected.toString("base64url"))
        return jsonResponse({ code: "INVALID_LOGOUT_PROOF" }, 403);
      let claim: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          return jsonResponse({ code: "INVALID_LOGOUT_PROOF" }, 403);
        claim = parsed as Record<string, unknown>;
      } catch { return jsonResponse({ code: "INVALID_LOGOUT_PROOF" }, 403); }
      const now = Date.now();
      if (claim.v !== 2 || claim.purpose !== "cf-device-logout" ||
          typeof claim.device !== "string" || !claim.device ||
          typeof claim.license !== "string" || !claim.license ||
          typeof claim.hwid !== "string" || !claim.hwid ||
          typeof claim.nonce !== "string" || !/^[0-9a-f]{32}$/.test(claim.nonce) ||
          typeof claim.generation !== "number" || !Number.isSafeInteger(claim.generation) ||
          typeof claim.expires !== "number" || !Number.isSafeInteger(claim.expires) ||
          Number(claim.expires) <= now || Number(claim.expires) > now + 3_600_000) {
        return jsonResponse({ code: "INVALID_LOGOUT_PROOF" }, 403);
      }
      // Two simultaneous one-time bearer submissions may contend for the
      // same write lock. Retry transient transaction failure within bounds.
      for (let attempt = 0; attempt < 4; attempt++) {
        let tx: Awaited<ReturnType<typeof db.transaction>> | undefined;
        try {
          tx = await db.transaction("write");
          await tx.lockLicense?.(claim.license);
        const found = await tx.execute({
          sql: "SELECT l.key FROM devices d JOIN licenses l ON l.id = d.license_id WHERE d.id = ? AND d.license_id = ? AND d.hwid = ? AND d.status = 'active' AND d.last_ping_at = ? LIMIT 1",
          args: [claim.device, claim.license, claim.hwid, claim.generation],
        });
        if (!found.rows.length) {
          await tx.rollback();
          return jsonResponse({ code: "DEVICE_UNBOUND" }, 403);
        }
        const updated = await tx.execute({
          sql: "UPDATE devices SET status = 'logged_out', last_ping_at = CASE WHEN last_ping_at >= ? THEN last_ping_at + 1 ELSE ? END WHERE id = ? AND license_id = ? AND hwid = ? AND status = 'active' AND last_ping_at = ? RETURNING id",
          args: [now, now, claim.device, claim.license, claim.hwid, claim.generation],
        });
        if (updated.rows.length !== 1) {
          await tx.rollback();
          return jsonResponse({ code: "DEVICE_UNBOUND" }, 403);
        }
        await tx.execute({
          sql: "INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at) VALUES (?, ?, NULL, ?, NULL, 'logout', 200, 'Authenticated device logout completed', ?)",
          args: ["log_" + crypto.randomBytes(6).toString("hex"), String(found.rows[0].key), claim.hwid, now],
        });
        await tx.commit();
        return jsonResponse({ success: true });
        } catch {
          try { await tx?.rollback(); } catch { /* preserve failure */ }
          if (attempt === 3) return jsonResponse({ error: SAFE_SERVER_ERROR }, 503);
        } finally { tx?.close(); }
        await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 15));
      }
      return jsonResponse({ error: SAFE_SERVER_ERROR }, 503);
    }

    if (
      (normalizedPath === "/v1/license/logout" ||
        normalizedPath === "/v1/license/deactivate") &&
      method === "POST"
    ) {
      // Key + HWID are identifiers, NOT authorization to unbind a device.
      // Match the Node v1 fail-closed contract; a Cloudflare proof-v2
      // implementation requires separately approved durable single-use
      // claims and must never fall back to this legacy mutation path.
      return jsonResponse({ code: "LOGOUT_PROOF_REQUIRED" }, 403);
    }

    // -----------------------------------------------------------------
    // STATS & AUDIT LOGS
    // -----------------------------------------------------------------
    if (normalizedPath === "/stats" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const oneDayAgo = Date.now() - 86400 * 1000;
      const statsRes = await db.execute({
        sql: `SELECT
          (SELECT COUNT(*) FROM apps) as total_apps,
          (SELECT COUNT(*) FROM licenses) as total_licenses,
          (SELECT COUNT(*) FROM licenses WHERE status = 'active') as active_licenses,
          (SELECT COUNT(*) FROM licenses WHERE status = 'expired') as expired_licenses,
          (SELECT COUNT(*) FROM licenses WHERE status = 'revoked') as revoked_licenses,
          (SELECT COUNT(*) FROM licenses WHERE status = 'suspended') as suspended_licenses,
          (SELECT COUNT(*) FROM devices WHERE status = 'active') as active_devices,
          (SELECT COUNT(*) FROM validation_logs WHERE created_at >= ?) as validations_24h`,
        args: [oneDayAgo],
      });

      const sRow = (statsRes.rows[0] as any) || {};

      return jsonResponse({
        totalApps: Number(sRow.total_apps || 0),
        totalLicenses: Number(sRow.total_licenses || 0),
        activeLicenses: Number(sRow.active_licenses || 0),
        expiredLicenses: Number(sRow.expired_licenses || 0),
        revokedLicenses: Number(sRow.revoked_licenses || 0),
        suspendedLicenses: Number(sRow.suspended_licenses || 0),
        activeDevices: Number(sRow.active_devices || 0),
        validations24h: Number(sRow.validations_24h || 0),
        uptime: 99.99,
        serverTime: Date.now(),
      });
    }

    if (normalizedPath === "/logs" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const limit = Number(url.searchParams.get("limit") || "100");
      const offset = Number(url.searchParams.get("offset") || "0");
      const action = url.searchParams.get("action");

      let query = "SELECT * FROM validation_logs WHERE 1=1";
      const args: any[] = [];
      if (action && action !== "all") {
        query += " AND action = ?";
        args.push(action);
      }
      query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
      args.push(limit, offset);

      const result = await db.execute({ sql: query, args });
      return jsonResponse({ logs: result.rows });
    }

    if (normalizedPath === "/logs" && method === "DELETE") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      await db.execute("DELETE FROM validation_logs");
      return jsonResponse({ success: true, message: "All logs cleared" });
    }

    // -----------------------------------------------------------------
    // SETTINGS & R2
    // -----------------------------------------------------------------
    if (normalizedPath === "/settings" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const configRes = await db.execute(
        "SELECT username, ed25519_public_key, r2_config_json FROM admin_config LIMIT 1",
      );
      if (configRes.rows.length === 0) {
        return errorResponse("Config not found", 404);
      }

      const row = configRes.rows[0];
      let r2Config: any = {};
      if (row.r2_config_json) {
        try {
          const parsed = JSON.parse(row.r2_config_json as string);
          r2Config = {
            accountId: parsed.accountId || "",
            accessKeyId: parsed.accessKeyId || "",
            bucketName: parsed.bucketName || "",
            publicUrl: parsed.publicUrl || "",
            privateBucketName: parsed.privateBucketName || "",
            secretAccessKey: parsed.secretAccessKey ? "••••••••••••••••" : "",
          };
        } catch {}
      }

      const rawUrl =
        env?.TURSO_DATABASE_URL ||
        env?.DATABASE_URL ||
        (typeof process !== "undefined"
          ? process.env?.TURSO_DATABASE_URL
          : "") ||
        "";
      const rawToken =
        env?.TURSO_AUTH_TOKEN ||
        (typeof process !== "undefined" ? process.env?.TURSO_AUTH_TOKEN : "") ||
        "";
      const hasTurso = !isTursoPlaceholder(rawUrl, rawToken);
      const tursoDbUrl = hasTurso ? rawUrl : "file:vcon_data.db";

      return jsonResponse({
        username: row.username,
        publicKeyPem: row.ed25519_public_key || null,
        r2Config,
        ...storageStatus(row.r2_config_json, { runtime: "cloudflare", env }),
        hasTursoEnv: hasTurso,
        tursoUrl: tursoDbUrl,
      });
    }

    if (normalizedPath === "/settings/r2" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const { accountId, accessKeyId, secretAccessKey, bucketName, publicUrl, privateBucketName } =
        body;
      let finalSecret = (secretAccessKey || "").trim();

      if (
        !finalSecret ||
        finalSecret === "••••••••••••••••" ||
        finalSecret.includes("•")
      ) {
        const existing = await db.execute(
          "SELECT r2_config_json FROM admin_config LIMIT 1",
        );
        if (existing.rows.length > 0 && existing.rows[0].r2_config_json) {
          try {
            const parsed = JSON.parse(
              existing.rows[0].r2_config_json as string,
            );
            if (
              parsed.secretAccessKey &&
              !parsed.secretAccessKey.includes("•")
            ) {
              finalSecret = parsed.secretAccessKey.trim();
            }
          } catch {
            // ignore
          }
        }
      }

      if (!finalSecret || finalSecret.includes("•")) {
        return errorResponse(
          "Please enter your actual Cloudflare R2 Secret Access Key (not the masked placeholder).",
          400,
        );
      }

      const cleanR2Config: R2Config = {
        accountId: (accountId || "").trim(),
        accessKeyId: (accessKeyId || "").trim(),
        secretAccessKey: finalSecret,
        bucketName: (bucketName || "").trim(),
        publicUrl: (publicUrl || "").trim(),
      };

      if (privateBucketName !== undefined && typeof privateBucketName !== "string") {
        return errorResponse("Invalid private bucket name", 400);
      }
      if (privateBucketName === undefined) {
        const existingConfig = await db.execute("SELECT r2_config_json FROM admin_config LIMIT 1");
        const stored = existingConfig.rows[0]?.r2_config_json;
        cleanR2Config.privateBucketName = stored ? JSON.parse(String(stored)).privateBucketName || "" : "";
      } else cleanR2Config.privateBucketName = privateBucketName.trim();
      if (cleanR2Config.privateBucketName && cleanR2Config.privateBucketName === cleanR2Config.bucketName) {
        return errorResponse("Use a separate private backup bucket", 400);
      }

      await db.execute({
        sql: "UPDATE admin_config SET r2_config_json = ?, updated_at = ?",
        args: [JSON.stringify(cleanR2Config), Date.now()],
      });

      return jsonResponse({
        success: true,
        message: "R2 configuration saved successfully",
      });
    }

    if (normalizedPath === "/settings/r2/test" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const testConfig = { ...(body as R2Config) };
      let finalSecret = (testConfig.secretAccessKey || "").trim();

      if (
        !finalSecret ||
        finalSecret === "••••••••••••••••" ||
        finalSecret.includes("•")
      ) {
        const existing = await db.execute(
          "SELECT r2_config_json FROM admin_config LIMIT 1",
        );
        if (existing.rows.length > 0 && existing.rows[0].r2_config_json) {
          try {
            const parsed = JSON.parse(
              existing.rows[0].r2_config_json as string,
            );
            if (
              parsed.secretAccessKey &&
              !parsed.secretAccessKey.includes("•")
            ) {
              finalSecret = parsed.secretAccessKey.trim();
            }
          } catch {
            // ignore
          }
        }
      }
      testConfig.secretAccessKey = finalSecret;

      const testRes = await testR2Connection(testConfig);
      return jsonResponse(testRes);
    }

    if (normalizedPath === "/r2/backups" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const result = await db.execute(
        "SELECT * FROM r2_backups ORDER BY created_at DESC LIMIT 50",
      );
      return jsonResponse({ backups: result.rows.map(backupRecord) }, 200, privateBackupHeaders);
    }

    if (normalizedPath === "/settings/crypto/rotate" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const newKeypair = generateRSAKeyPair(2048);
      await db.execute({
        sql: "UPDATE admin_config SET ed25519_private_key = ?, ed25519_public_key = ?, updated_at = ?",
        args: [newKeypair.privateKeyPem, newKeypair.publicKeyPem, Date.now()],
      });

      return jsonResponse({
        success: true,
        message: "Enterprise RSA 2048-bit keys rotated successfully",
        publicKeyPem: newKeypair.publicKeyPem,
      });
    }

    // -----------------------------------------------------------------
    // SITE SETTINGS & BRANDING CONTROL
    // -----------------------------------------------------------------
    const defaultSiteSettings = {
      siteName: "LicenX",
      siteTagline:
        "Enterprise Software Licensing & Hardware Authorization Engine",
      siteTitle: "LicenX – Software Licensing & Device Verification Engine",
      metaDescription:
        "High-security RSA-2048 licensed distribution platform with hardware device fingerprinting and self-service device control.",
      logoUrl: "",
      faviconUrl: "",
      ogImageUrl: "",
      footerText:
        "© 2026 LicenX Open-Source Licensing Engine. All rights reserved.",
      supportEmail: "support@vcon.local",
      telegramUrl: "",
      discordUrl: "",
      docsUrl: "",
      buyLicenseUrl: "#",
      allowPublicCheck: true,
      allowPublicReset: true,
      noticeBanner: "",
      noticeBannerEnabled: false,
    };

    if (
      (normalizedPath === "/public/site-settings" ||
        normalizedPath === "/v1/public/site-settings") &&
      method === "GET"
    ) {
      const configRes = await db.execute(
        "SELECT site_settings_json FROM admin_config LIMIT 1",
      );
      let siteSettings = { ...defaultSiteSettings };

      if (configRes.rows.length > 0 && configRes.rows[0].site_settings_json) {
        try {
          const parsed = JSON.parse(
            configRes.rows[0].site_settings_json as string,
          );
          siteSettings = { ...siteSettings, ...parsed };
        } catch {}
      }

      return jsonResponse(siteSettings, 200, {
        "Cache-Control": "no-cache, no-store, must-revalidate",
      });
    }

    if (normalizedPath === "/settings/site" && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const configRes = await db.execute(
        "SELECT site_settings_json, r2_config_json FROM admin_config LIMIT 1",
      );
      let siteSettings = { ...defaultSiteSettings };
      let r2Configured = false;

      if (configRes.rows.length > 0) {
        const row = configRes.rows[0];
        if (row.site_settings_json) {
          try {
            const parsed = JSON.parse(row.site_settings_json as string);
            siteSettings = { ...siteSettings, ...parsed };
          } catch {}
        }
        if (row.r2_config_json) {
          try {
            const r2 = JSON.parse(row.r2_config_json as string);
            r2Configured = Boolean(
              r2.accountId &&
              r2.accessKeyId &&
              r2.secretAccessKey &&
              r2.bucketName,
            );
          } catch {}
        }
      }

      return jsonResponse({ siteSettings, r2Configured, ...storageStatus(configRes.rows[0]?.r2_config_json, { runtime: "cloudflare", env }) });
    }

    if (normalizedPath === "/settings/site" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const configRes = await db.execute(
        "SELECT site_settings_json FROM admin_config LIMIT 1",
      );
      let existingSettings = { ...defaultSiteSettings };

      if (configRes.rows.length > 0 && configRes.rows[0].site_settings_json) {
        try {
          existingSettings = {
            ...existingSettings,
            ...JSON.parse(configRes.rows[0].site_settings_json as string),
          };
        } catch {}
      }

      const updatedSettings = {
        ...existingSettings,
        ...body,
      };

      const jsonStr = JSON.stringify(updatedSettings);
      await db.execute({
        sql: "UPDATE admin_config SET site_settings_json = ?, updated_at = ?",
        args: [jsonStr, Date.now()],
      });

      return jsonResponse({ success: true, siteSettings: updatedSettings });
    }

    if (normalizedPath === "/settings/upload" && method === "POST") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized) return errorResponse(auth.error || "Unauthorized", auth.status || 401);
      try {
        const asset = prepareAssetUpload(body);
        const storage = await loadStorage(db, { runtime: "cloudflare", env });
        const result = await storage.putPublic(asset.key, asset.data, asset.contentType);
        return jsonResponse({ success: true, ...result });
      } catch (error) {
        const failure = storageError(error);
        return errorResponse(failure.message, failure.status);
      }
    }

    if (normalizedPath.startsWith("/storage/backups/") && method === "GET") {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized) return errorResponse(auth.error || "Unauthorized", auth.status || 401);
      try {
        const storage = await loadStorage(db, { runtime: "cloudflare", env });
        const file = await readBackup(db, storage, normalizedPath.slice("/storage/backups/".length));
        return new Response(file.data as BodyInit, { status: 200, headers: {
          ...corsHeaders, ...privateBackupHeaders, "Content-Type": file.contentType,
          "Content-Disposition": `attachment; filename="${file.filename}"`,
        } });
      } catch (error) {
        const failure = storageError(error);
        return new Response(JSON.stringify({ error: failure.message, code: failure.code }), { status: failure.status, headers: { ...corsHeaders, ...privateBackupHeaders, "Content-Type": "application/json" } });
      }
    }

    // -----------------------------------------------------------------
    // PUBLIC ASSET / S3 STORAGE PROXY (Permanent Non-Expiring Serving)
    // -----------------------------------------------------------------
    if (
      (normalizedPath.startsWith("/public/assets/") ||
        normalizedPath.startsWith("/storage/file/")) &&
      method === "GET"
    ) {
      let assetKey = normalizedPath.replace(
        /^\/(public\/assets|storage\/file)\//,
        "",
      );
      try {
        assetKey = decodeURIComponent(assetKey);
      } catch {
        // ignore decoding errors
      }

      try {
      assertPublicAssetKey(assetKey);

      const storage = await loadStorage(db, { runtime: "cloudflare", env });
      const fileRes = await storage.readPublic(assetKey);

      return new Response(fileRes.data as unknown as BodyInit, {
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type": fileRes.contentType || "application/octet-stream",
          ...publicAssetHeaders,
        },
      });
      } catch (error) {
        const failure = storageError(error);
        return errorResponse(failure.message, failure.status);
      }
    }

    // Restricted Public API controls — admin session only.
    if (normalizedPath === "/public-license-api-control" ||
        normalizedPath.startsWith("/public-license-api-control/domains")) {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized) return errorResponse(auth.error || "Unauthorized", auth.status || 401);
      try {
        if (normalizedPath === "/public-license-api-control") {
          if (method === "GET") return jsonResponse({ success: true, ...await getPublicApiControl(db), environment_enabled: (env?.PUBLIC_LICENSE_CHECK_ENABLED ?? (typeof process !== 'undefined' ? process.env.PUBLIC_LICENSE_CHECK_ENABLED : undefined)) !== 'false' });
          if (method === "PUT") return jsonResponse(await setPublicApiEnabled(db, body?.enabled));
        }
        if (normalizedPath === "/public-license-api-control/domains" && method === "POST") {
          return jsonResponse(await createPublicApiDomain(db, body || {}), 201);
        }
        const match = normalizedPath.match(/^\/public-license-api-control\/domains\/([a-zA-Z0-9-]{1,128})$/);
        if (match) {
          if (method === "PATCH") return jsonResponse(await updatePublicApiDomain(db, match[1], body?.enabled));
          if (method === "DELETE") return jsonResponse(await revokePublicApiDomain(db, match[1]));
        }
        return errorResponse("Method not allowed", 405);
      } catch (error) {
        return errorResponse(error instanceof PublicApiControlError ? error.message : SAFE_SERVER_ERROR,
          error instanceof PublicApiControlError ? error.status : 500);
      }
    }

    // -----------------------------------------------------------------
    // ADMIN PANEL API KEY MANAGEMENT ENDPOINTS (Session Authenticated)
    // -----------------------------------------------------------------
    if (
      (normalizedPath === "/admin-api-keys" ||
        normalizedPath === "/api/admin-api-keys") &&
      method === "GET"
    ) {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const result = await db.execute(
        "SELECT id, name, key_prefix, permissions_json, app_id, last_used_at, status, created_at FROM admin_api_keys ORDER BY created_at DESC",
      );
      return jsonResponse({
        success: true,
        keys: result.rows,
      });
    }

    if (
      (normalizedPath === "/admin-api-keys" ||
        normalizedPath === "/api/admin-api-keys") &&
      method === "POST"
    ) {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const {
        name,
        prefix = "live",
        permissions = ["licenses:create", "licenses:read", "licenses:manage"],
        app_id = null,
      } = body;

      if (!name || typeof name !== "string" || !name.trim()) {
        return errorResponse("Key name is required", 400);
      }

      const generated = generateAdminApiKey(prefix);
      const now = Date.now();
      const permsJson = JSON.stringify(
        Array.isArray(permissions) && permissions.length > 0
          ? permissions
          : ["licenses:create", "licenses:read", "licenses:manage"],
      );

      await db.execute({
        sql: "INSERT INTO admin_api_keys (id, name, key_prefix, secret_hash, permissions_json, app_id, last_used_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, 'active', ?)",
        args: [
          generated.id,
          name.trim(),
          generated.keyPrefix,
          generated.secretHash,
          permsJson,
          app_id ? String(app_id).trim() : null,
          now,
        ],
      });

      return jsonResponse(
        {
          success: true,
          key: {
            id: generated.id,
            name: name.trim(),
            key_prefix: generated.keyPrefix,
            secret: generated.secret,
            permissions: JSON.parse(permsJson),
            app_id: app_id ? String(app_id).trim() : null,
            status: "active",
            created_at: now,
          },
        },
        201,
      );
    }

    if (
      (normalizedPath.startsWith("/admin-api-keys/") ||
        normalizedPath.startsWith("/api/admin-api-keys/")) &&
      method === "DELETE"
    ) {
      const auth = await verifyAdminAuth(request, env);
      if (!auth.authorized)
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);

      const keyId = normalizedPath.replace(/^\/(api\/)?admin-api-keys\//, "");
      await db.execute({
        sql: "DELETE FROM admin_api_keys WHERE id = ?",
        args: [keyId],
      });
      return jsonResponse({
        success: true,
        message: "Admin API key deleted successfully",
      });
    }

    // -----------------------------------------------------------------
    // EXTERNAL STORE REST API ENDPOINTS (/api/v1/admin/*)
    // -----------------------------------------------------------------
    if (
      (normalizedPath === "/api/v1/admin/licenses" ||
        normalizedPath === "/v1/admin/licenses") &&
      method === "POST"
    ) {
      const auth = await verifyAdminApiKey(request, env, "licenses:create");
      if (!auth.authorized) {
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);
      }

      if (bodyParseFailed) return errorResponse("Invalid JSON request body", 400);
      const validationError = validateAdminLicenseCreation(body);
      if (validationError) return errorResponse(validationError, 400);
      const {
        key,
        prefix = "VCON",
        tier = "Standard",
        app_id = null,
        app_slug = null,
        device_limit = 1,
        validity_type = "lifetime",
        validity_value = 0,
        customer_name = "",
        customer_email = "",
        notes = "",
        expires_at = null,
      } = body;

      const apiKeyScopeAppId = auth.apiKey?.app_id || null;

      // 1. Resolve target app (by app_id or app_slug)
      let resolvedAppId: string | null = null;
      let resolvedAppSlug: string | null = null;
      const requestedAppIdentifier =
        app_id || app_slug ? String(app_id || app_slug).trim() : null;

      if (
        requestedAppIdentifier &&
        requestedAppIdentifier.toLowerCase() !== "global"
      ) {
        const appRes = await db.execute({
          sql: "SELECT id, app_slug FROM apps WHERE id = ? OR app_slug = ? LIMIT 1",
          args: [requestedAppIdentifier, requestedAppIdentifier],
        });
        if (appRes.rows.length === 0) {
          return errorResponse(
            `Invalid app specified: '${requestedAppIdentifier}' does not match any registered application`,
            400,
          );
        }
        const appRow = appRes.rows[0] as any;
        resolvedAppId = appRow.id;
        resolvedAppSlug = appRow.app_slug;
      } else if (apiKeyScopeAppId) {
        // Inherit API key's scoped app automatically when body omits app
        const appRes = await db.execute({
          sql: "SELECT id, app_slug FROM apps WHERE id = ? LIMIT 1",
          args: [apiKeyScopeAppId],
        });
        if (appRes.rows.length > 0) {
          const appRow = appRes.rows[0] as any;
          resolvedAppId = appRow.id;
          resolvedAppSlug = appRow.app_slug;
        } else {
          resolvedAppId = apiKeyScopeAppId;
        }
      }

      // 2. Cross-App Authorization Guard:
      // If the API key is restricted to a specific app, prevent creating licenses for a different app
      if (apiKeyScopeAppId && resolvedAppId !== apiKeyScopeAppId) {
        return errorResponse(
          `Forbidden: This API key is restricted to application ID '${apiKeyScopeAppId}' and cannot issue licenses for another application`,
          403,
        );
      }

      const finalKey = key
        ? key.trim().toUpperCase()
        : generateLicenseKey(prefix);
      const pin = generateLicensePin();
      const id = "lic_" + crypto.randomBytes(8).toString("hex");
      const now = Date.now();
      const computedExpiresAt = expires_at;

      await db.execute({
        sql: "INSERT INTO licenses (id, key, status, tier, app_id, device_limit, validity_type, validity_value, activated_at, expires_at, created_at, customer_name, customer_email, notes, pin) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)",
        args: [
          id,
          finalKey,
          tier,
          resolvedAppId,
          Number(device_limit) || 1,
          validity_type,
          Number(validity_value) || 0,
          computedExpiresAt,
          now,
          customer_name || null,
          customer_email || null,
          notes || null,
          pin,
        ],
      });

      return jsonResponse(
        {
          success: true,
          license: {
            id,
            key: finalKey,
            pin,
            status: "active",
            tier,
            app_id: resolvedAppId,
            app_slug: resolvedAppSlug,
            device_limit: Number(device_limit) || 1,
            validity_type,
            validity_value: Number(validity_value) || 0,
            expires_at: computedExpiresAt,
            created_at: now,
            customer_name: customer_name || null,
            customer_email: customer_email || null,
            notes: notes || null,
          },
        },
        201,
      );
    }

    if (
      (normalizedPath.startsWith("/api/v1/admin/licenses/") ||
        normalizedPath.startsWith("/v1/admin/licenses/")) &&
      !normalizedPath.endsWith("/reset") &&
      !normalizedPath.endsWith("/status") &&
      method === "GET"
    ) {
      const auth = await verifyAdminApiKey(request, env, "licenses:read");
      if (!auth.authorized) {
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);
      }

      const keyParam = normalizedPath.replace(
        /^\/(api\/)?v1\/admin\/licenses\//,
        "",
      );
      if (!keyParam) {
        return errorResponse("Missing license key", 400);
      }

      const cleanKey = decodeAdminLicensePathKey(keyParam);
      if (cleanKey === null) return errorResponse("Invalid license key encoding", 400);
      const licRes = await db.execute({
        sql: "SELECT id, key, status, tier, app_id, device_limit, validity_type, validity_value, activated_at, expires_at, created_at, customer_name, customer_email, notes, pin FROM licenses WHERE key = ? LIMIT 1",
        args: [cleanKey],
      });

      if (licRes.rows.length === 0) {
        return errorResponse("License not found", 404);
      }

      const lic = licRes.rows[0];
      if (auth.apiKey?.app_id && lic.app_id !== auth.apiKey.app_id) {
        return errorResponse("Forbidden: application scope mismatch", 403);
      }
      const now = Date.now();
      let currentStatus = lic.status as string;

      if (
        lic.expires_at &&
        now > Number(lic.expires_at) &&
        currentStatus === "active"
      ) {
        currentStatus = "expired";
        await db.execute({
          sql: "UPDATE licenses SET status = 'expired' WHERE id = ?",
          args: [lic.id],
        });
      }

      const devicesRes = await db.execute({
        sql: "SELECT id, hwid, device_name, os_info, ip_address, first_bound_at, last_ping_at, status FROM devices WHERE license_id = ? AND status = 'active' ORDER BY last_ping_at DESC, first_bound_at DESC",
        args: [lic.id],
      });

      return jsonResponse({
        success: true,
        license: {
          id: lic.id,
          key: lic.key,
          pin: lic.pin,
          status: currentStatus,
          tier: lic.tier,
          app_id: lic.app_id || null,
          device_limit: Number(lic.device_limit),
          bound_devices_count: devicesRes.rows.length,
          validity_type: lic.validity_type,
          validity_value: Number(lic.validity_value),
          activated_at: lic.activated_at ? Number(lic.activated_at) : null,
          expires_at: lic.expires_at ? Number(lic.expires_at) : null,
          created_at: Number(lic.created_at),
          customer_name: lic.customer_name || null,
          customer_email: lic.customer_email || null,
          notes: lic.notes || null,
          devices: devicesRes.rows,
        },
      });
    }

    if (
      (normalizedPath.startsWith("/api/v1/admin/licenses/") ||
        normalizedPath.startsWith("/v1/admin/licenses/")) &&
      normalizedPath.endsWith("/reset") &&
      method === "POST"
    ) {
      const auth = await verifyAdminApiKey(request, env, "licenses:manage");
      if (!auth.authorized) {
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);
      }

      const keyParam = normalizedPath
        .replace(/^\/(api\/)?v1\/admin\/licenses\//, "")
        .replace(/\/reset$/, "");
      if (!keyParam) {
        return errorResponse("Missing license key", 400);
      }

      const cleanKey = decodeAdminLicensePathKey(keyParam);
      if (cleanKey === null) return errorResponse("Invalid license key encoding", 400);
      const licRes = await db.execute({
        sql: "SELECT id, app_id FROM licenses WHERE key = ? LIMIT 1",
        args: [cleanKey],
      });

      if (licRes.rows.length === 0) {
        return errorResponse("License not found", 404);
      }

      if (auth.apiKey?.app_id && licRes.rows[0].app_id !== auth.apiKey.app_id) {
        return errorResponse("Forbidden: application scope mismatch", 403);
      }
      const licId = licRes.rows[0].id as string;
      const deleteRes = await db.execute({
        sql: "DELETE FROM devices WHERE license_id = ?",
        args: [licId],
      });

      return jsonResponse({
        success: true,
        message:
          "All devices unbound successfully. License is fresh and ready for new hardware.",
        reset_devices_count: deleteRes.rowsAffected ?? 0,
      });
    }

    if (
      (normalizedPath.startsWith("/api/v1/admin/licenses/") ||
        normalizedPath.startsWith("/v1/admin/licenses/")) &&
      normalizedPath.endsWith("/status") &&
      method === "PATCH"
    ) {
      const auth = await verifyAdminApiKey(request, env, "licenses:manage");
      if (!auth.authorized) {
        return errorResponse(auth.error || "Unauthorized", auth.status || 401);
      }

      const keyParam = normalizedPath
        .replace(/^\/(api\/)?v1\/admin\/licenses\//, "")
        .replace(/\/status$/, "");
      if (!keyParam) {
        return errorResponse("Missing license key", 400);
      }

      const { status } = body;
      const validStatuses = ["active", "suspended", "revoked", "expired"];
      if (!status || !validStatuses.includes(status)) {
        return errorResponse(
          "Invalid status. Must be one of: " + validStatuses.join(", "),
          400,
        );
      }

      const cleanKey = decodeAdminLicensePathKey(keyParam);
      if (cleanKey === null) return errorResponse("Invalid license key encoding", 400);
      const licRes = await db.execute({
        sql: "SELECT id, status, app_id FROM licenses WHERE key = ? LIMIT 1",
        args: [cleanKey],
      });

      if (licRes.rows.length === 0) {
        return errorResponse("License not found", 404);
      }

      if (auth.apiKey?.app_id && licRes.rows[0].app_id !== auth.apiKey.app_id) {
        return errorResponse("Forbidden: application scope mismatch", 403);
      }
      const licId = licRes.rows[0].id as string;
      await db.execute({
        sql: "UPDATE licenses SET status = ? WHERE id = ?",
        args: [status, licId],
      });

      return jsonResponse({
        success: true,
        message: "License status updated to " + status,
        license_key: cleanKey,
        status,
      });
    }

    // If path is not recognized
    return jsonResponse(
      { error: `Endpoint not found: ${method} ${pathname}` },
      404,
    );
  } catch (error: unknown) {
    if (isLicenseValidationRequest && diagnosticRequestId) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack || "" : "";
      const safeMessage = redactValidationDiagnosticText(
        errorMessage,
        request,
        env,
        body,
      );
      const safeStack = redactValidationDiagnosticText(
        errorStack,
        request,
        env,
        body,
      );

      console.error(
        "[License Validation Diagnostic]",
        JSON.stringify({
          request_id: diagnosticRequestId,
          stage: validationStage,
          error_name: errorName,
          error_message: safeMessage,
          error_stack: safeStack,
        }),
      );

      return jsonResponse(
        {
          error: SAFE_SERVER_ERROR,
          request_id: diagnosticRequestId,
          ...(adminDiagnosticsAuthorized
            ? {
                diagnostic: {
                  request_id: diagnosticRequestId,
                  stage: validationStage,
                  error_name: errorName,
                  error_message: safeMessage,
                },
              }
            : {}),
        },
        500,
        { "Cache-Control": "no-store" },
      );
    }

    const requestId = crypto.randomUUID();
    const errorName = error instanceof Error ? error.name : "UnknownError";
    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorStack = error instanceof Error ? error.stack || "" : "";
    console.error(
      "[Cloudflare API Error]",
      JSON.stringify({
        request_id: requestId,
        error_name: redactValidationDiagnosticText(
          errorName,
          request,
          env,
          body,
        ),
        error_message: redactValidationDiagnosticText(
          errorMessage,
          request,
          env,
          body,
        ),
        error_stack: redactValidationDiagnosticText(
          errorStack,
          request,
          env,
          body,
        ),
      }),
    );
    return jsonResponse(
      { error: SAFE_SERVER_ERROR, request_id: requestId },
      500,
      { "Cache-Control": "no-store" },
    );
  }
}
