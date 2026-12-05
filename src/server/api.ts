import { loadStorage, storageStatus, prepareAssetUpload, assertPublicAssetKey, publicAssetHeaders, privateBackupHeaders, backupRecord, saveBackup, readBackup, backupFailure, storageError } from "./storage/index.js";
import * as archiverModule from "archiver";
import { NextFunction, Request, Response, Router } from "express";
import crypto from "node:crypto";
import { ownerBootstrapRequired, validOwnerSetupCode } from "./bootstrap.js";
import fs from "node:fs";
import path from "node:path";
import {
  ADMIN_CSRF_COOKIE,
  ADMIN_SESSION_COOKIE,
  clearAdminSessionCookie,
  createAdminCsrfCookie,
  createAdminSessionCookie,
  getCookieValue,
  isValidAdminCsrfValues,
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
  signPayload,
  verifyPassword,
  verifySessionToken,
} from "./crypto.js";
import { getDbClient, isTursoPlaceholder } from "./db.js";
import { acceptDeviceStats, allowDeviceStatsIp, DeviceStatsError, getLicenseDeviceStats, issueDeviceStatsSession, refreshDeviceStatsSession } from "./deviceStats.js";
import { issueSdkDiagnosticCapability, ingestSdkDiagnostic, ingestAdminDiagnostic,
  listSafeDiagnostics, recordInternalDiagnostic, isDiagnosticCode, isIncidentId } from "./diagnostics.js";
import { closeRealtimeDeviceSessions, getRealtimePresenceReport } from "./realtime/presence.js";
import { prepareDeviceLogoutProof, activateDeviceLogoutProof, invalidateDeviceLogoutProof, takeDeviceLogoutProof, restoreDeviceLogoutProof } from "./realtime/logoutProof.js";
import {
  getActiveAdminRealtimeGateway,
  isAllowedAdminRealtimeOrigin,
  revokeAdminRealtimeSession,
} from "./realtime/adminGateway.js";
import { validateAdminLicenseCreation } from "./adminApiInput.js";
import { createAdminApiRateLimiter } from "./adminApiRateLimiter.js";
import { runRestrictedPublicLicenseCheck, PUBLIC_LICENSE_CHECK_PATH } from "./restrictedPublicLicenseCheck.js";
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
import { runServerDiagnostics } from "./serverDiagnostics.js";
import { PublicCatalogError, publicSiteSettingsProjection, readAdminPublicCatalog,
  readPublishedPublicCatalog, saveExistingSiteSettings, updateAdminPublicCatalog } from "./publicCatalog.js";
import {
  clearUserControlPinAttempts,
  getUserControlPinRateLimit,
  recordFailedUserControlPinAttempt,
} from "./userControlRateLimit.js";
const archiver = (archiverModule as any).default || archiverModule;
const SAFE_SERVER_ERROR = "Internal server error";

export const apiRouter = Router();

// SD-01: fixed probes only; protected by existing Admin session and CSRF middleware.
apiRouter.post("/admin/server-diagnostics/run", requireAdminAuth, async (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store");
  if ((req.body !== undefined && (typeof req.body !== "object" || req.body === null ||
      Array.isArray(req.body) || Object.keys(req.body).length !== 0)) ||
      Object.keys(req.query).length !== 0) {
    res.status(400).json({ code: "INVALID_DIAGNOSTICS_REQUEST" });
    return;
  }
  try {
    const outcome = await runServerDiagnostics();
    if (outcome.status === 200) res.json(outcome.report);
    else res.status(outcome.status).json({ code: outcome.error });
  } catch {
    res.status(503).json({ code: "DIAGNOSTICS_UNAVAILABLE" });
  }
});

// LX-S01: bounded diagnostic intake; neither endpoint can grant a license/device privilege.
apiRouter.post("/v1/diagnostics/report", (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const header = req.headers.authorization;
  const token = typeof header === "string" && header.startsWith("Bearer ")
    ? header.slice(7) : null;
  const outcome = ingestSdkDiagnostic(token, req.body);
  const status = { accepted: 202, unauthorized: 401, invalid: 400, rate_limited: 429 }[outcome];
  res.status(status).json({ code: "DIAGNOSTIC_" + outcome.toUpperCase() });
});

apiRouter.post("/diagnostics/admin", requireAdminAuth, (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const outcome = ingestAdminDiagnostic(req.body);
  res.status(outcome === "accepted" ? 202 : outcome === "rate_limited" ? 429 : 400)
    .json({ code: "DIAGNOSTIC_" + outcome.toUpperCase() });
});

apiRouter.get("/diagnostics", requireAdminAuth, (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const { limit, code, incident_id } = req.query;
  const n = limit === undefined ? 50 : Number(limit);
  if (!Number.isSafeInteger(n) || n < 1 || n > 100 ||
      (code !== undefined && !isDiagnosticCode(code)) ||
      (incident_id !== undefined && !isIncidentId(incident_id))) {
    res.status(400).json({ code: "INVALID_DIAGNOSTIC_FILTER" });
    return;
  }
  res.json({
    ...listSafeDiagnostics({
      limit: n,
      code: typeof code === "string" ? code : undefined,
      incident_id: typeof incident_id === "string" ? incident_id : undefined,
    }),
    serverTime: Date.now(),
    serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
});

// In-memory admin auth caching to eliminate redundant DB queries on every request
let cachedAdminConfig: {
  jwtSecret: string;
  username: string;
  cachedAt: number;
  db: ReturnType<typeof getDbClient>;
} | null = null;
const ADMIN_CONFIG_CACHE_TTL = 60 * 1000; // 60 seconds

function adminRequestUrl(req: Request): string {
  return `${req.protocol}://${req.get("host")}${req.originalUrl}`;
}

function isBrowserRequest(req: Request): boolean {
  return Boolean(
    req.headers.origin ||
    req.headers["sec-fetch-site"] ||
    req.headers["x-csrf-token"] ||
    getCookieValue(req.headers.cookie, ADMIN_CSRF_COOKIE) ||
    getCookieValue(req.headers.cookie, ADMIN_SESSION_COOKIE),
  );
}

function hasValidAdminCsrf(req: Request): boolean {
  return isValidAdminCsrfValues(
    req.headers.cookie,
    req.headers["x-csrf-token"] as string | undefined,
    req.headers.origin,
    adminRequestUrl(req),
    req.headers["sec-fetch-site"] as string | undefined,
  );
}

export function invalidateAdminConfigCache(): void {
  cachedAdminConfig = null;
}

// Middleware: Authenticate Admin using Bearer token (High Performance Cached)
export async function requireAdminAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    const cookieToken = getCookieValue(
      req.headers.cookie,
      ADMIN_SESSION_COOKIE,
    );
    const useCookie = !authHeader && Boolean(cookieToken);
    const token = authHeader?.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : useCookie
        ? cookieToken
        : null;
    if (!token) {
      res.status(401).json({ error: "Unauthorized: Missing token" });
      return;
    }

    if (
      useCookie &&
      !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase()) &&
      !hasValidAdminCsrf(req)
    ) {
      res.status(403).json({ error: "Invalid CSRF token" });
      return;
    }
    const now = Date.now();
    const authDb = getDbClient();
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
      const db = getDbClient();
      const configResult = await db.execute(
        "SELECT jwt_secret, username FROM admin_config LIMIT 1",
      );

      if (configResult.rows.length === 0) {
        res.status(401).json({ error: "System not initialized" });
        return;
      }

      const configRow = configResult.rows[0];
      jwtSecret = configRow.jwt_secret as string;
      username = configRow.username as string;
      cachedAdminConfig = { jwtSecret, username, cachedAt: now, db: authDb };
    }

    const session = verifySessionToken(token, jwtSecret);

    if (!session) {
      res.status(401).json({ error: "Unauthorized: Invalid or expired token" });
      return;
    }

    (req as any).adminUser = session.username;
    next();
  } catch {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
}

// -------------------------------------------------------------
// SETUP & STATUS
// -------------------------------------------------------------

apiRouter.get("/setup/status", async (req: Request, res: Response) => {
  try {
    const db = getDbClient();
    const result = await db.execute(
      "SELECT id, username, ed25519_public_key, r2_config_json FROM admin_config LIMIT 1",
    );

    const isInitialized = result.rows.length > 0;
    let r2Configured = false;
    let hasTurso = !isTursoPlaceholder(
      process.env.TURSO_DATABASE_URL,
      process.env.TURSO_AUTH_TOKEN,
    );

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

    res.json({
      initialized: isInitialized,
      ownerCodeRequired: ownerBootstrapRequired(),
      adminUsername: null,
      r2Configured,
      ...storageStatus(result.rows[0]?.r2_config_json),
      hasTursoEnv: hasTurso,
      serverTime: Date.now(),
    });
  } catch {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

apiRouter.post("/setup/init", async (req: Request, res: Response) => {
  try {
    if (isBrowserRequest(req) && !hasValidAdminCsrf(req)) {
      res.status(403).json({ error: "Invalid CSRF token" });
      return;
    }

    const db = getDbClient();
    const { username, password, r2Config, ownerSetupCode } = req.body ?? {};
    if (ownerBootstrapRequired() && !validOwnerSetupCode(ownerSetupCode)) {
      res.status(403).json({ error: "Invalid owner setup code" });
      return;
    }
    if (!ownerBootstrapRequired()) {
      const existing = await db.execute("SELECT id FROM admin_config LIMIT 1");
      if (existing.rows.length > 0) {
        res.status(400).json({ error: "Admin is already initialized. Please login." });
        return;
      }
    }
    if (!username || !password) {
      res.status(400).json({ error: "Username and password are required" });
      return;
    }

    if (typeof password !== "string" || password.length < 12) {
      res
        .status(400)
        .json({ error: "Password must be at least 12 characters" });
      return;
    }

    const keypair = generateRSAKeyPair(2048);
    const jwtSecret = crypto.randomBytes(32).toString("hex");
    const passwordHash = hashPassword(password);
    const now = Date.now();
    const id = "admin_" + crypto.randomBytes(8).toString("hex");

    const r2Json = r2Config ? JSON.stringify(r2Config) : null;

    const ownerTx = ownerBootstrapRequired() ? await db.transaction("write") : null;
    try {
      if (ownerTx) {
        await ownerTx.execute("SELECT pg_advisory_xact_lock(1280197465)");
        const existing = await ownerTx.execute("SELECT id FROM admin_config LIMIT 1");
        if (existing.rows.length) {
          await ownerTx.rollback();
          res.status(409).json({ error: "Admin is already initialized. Please login." });
          return;
        }
      }
      await (ownerTx ?? db).execute({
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
      if (ownerTx) await ownerTx.commit();
    } catch (setupError) {
      if (ownerTx) await ownerTx.rollback();
      throw setupError;
    } finally {
      ownerTx?.close();
    }

    const token = createSessionToken(
      {
        username: username.trim(),
        exp: Math.floor(Date.now() / 1000) + 86400 * 30,
        ...{ jti: crypto.randomUUID() },
      },
      jwtSecret,
    );

    res.setHeader("Set-Cookie", createAdminSessionCookie(token));
    res.json({
      success: true,
      username: username.trim(),
      publicKeyPem: keypair.publicKeyPem,
    });
  } catch {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

// -------------------------------------------------------------
// AUTH
// -------------------------------------------------------------

apiRouter.get("/auth/csrf", (req: Request, res: Response) => {
  const existingToken = getCookieValue(req.headers.cookie, ADMIN_CSRF_COOKIE);
  const token =
    existingToken && /^[0-9a-f]{64}$/.test(existingToken)
      ? existingToken
      : crypto.randomBytes(32).toString("hex");
  res.setHeader("Set-Cookie", createAdminCsrfCookie(token));
  res.json({ csrfToken: token });
});

// Browser bootstrap proof is one-use, HttpOnly and never returned in JSON.
apiRouter.post("/admin/realtime/bootstrap", requireAdminAuth, (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const gateway = getActiveAdminRealtimeGateway();
  if (!gateway) {
    res.status(404).json({ code: "ADMIN_REALTIME_DISABLED" });
    return;
  }
  const sessionToken = getCookieValue(req.headers.cookie, ADMIN_SESSION_COOKIE);
  if (!sessionToken || req.headers.authorization ||
      !isAllowedAdminRealtimeOrigin(req.headers.origin, req.get("host")) ||
      !hasValidAdminCsrf(req)) {
    res.status(403).json({ code: "ADMIN_REALTIME_FORBIDDEN" });
    return;
  }
  const proofCookie = gateway.issueBootstrap(sessionToken);
  if (!proofCookie) {
    res.status(503).json({ code: "ADMIN_REALTIME_UNAVAILABLE" });
    return;
  }
  res.setHeader("Set-Cookie", proofCookie);
  res.json({ expires_in_seconds: 30 });
});

apiRouter.post("/auth/logout", (req: Request, res: Response) => {
  if (isBrowserRequest(req) && !hasValidAdminCsrf(req)) {
    res.status(403).json({ error: "Invalid CSRF token" });
    return;
  }
  const sessionToken = getCookieValue(req.headers.cookie, ADMIN_SESSION_COOKIE);
  if (sessionToken) revokeAdminRealtimeSession(sessionToken);
  res.setHeader("Set-Cookie", clearAdminSessionCookie());
  res.json({ success: true });
});

apiRouter.post("/auth/login", async (req: Request, res: Response) => {
  try {
    if (isBrowserRequest(req) && !hasValidAdminCsrf(req)) {
      res.status(403).json({ error: "Invalid CSRF token" });
      return;
    }

    const { username, password } = req.body;
    if (!username || !password) {
      res.status(400).json({ error: "Username and password required" });
      return;
    }

    const db = getDbClient();
    const attemptKey = createAdminLoginAttemptKey(
      username,
      req.ip || req.socket.remoteAddress || "unknown",
    );
    const currentLimit = await getAdminLoginRateLimit(db, attemptKey);
    if (currentLimit.blocked) {
      res.setHeader("Retry-After", String(currentLimit.retryAfterSeconds));
      res
        .status(429)
        .json({ error: "Too many login attempts. Try again later." });
      return;
    }

    const result = await db.execute({
      sql: "SELECT username, password_hash, jwt_secret FROM admin_config WHERE username = ? LIMIT 1",
      args: [username.trim()],
    });

    if (result.rows.length === 0) {
      const limit = await recordFailedAdminLoginAttempt(db, attemptKey);
      if (limit.blocked) {
        res.setHeader("Retry-After", String(limit.retryAfterSeconds));
      }
      res.status(limit.blocked ? 429 : 401).json({
        error: limit.blocked
          ? "Too many login attempts. Try again later."
          : "Invalid credentials",
      });
      return;
    }

    const row = result.rows[0];
    const isValid = verifyPassword(password, row.password_hash as string);

    if (!isValid) {
      const limit = await recordFailedAdminLoginAttempt(db, attemptKey);
      if (limit.blocked) {
        res.setHeader("Retry-After", String(limit.retryAfterSeconds));
      }
      res.status(limit.blocked ? 429 : 401).json({
        error: limit.blocked
          ? "Too many login attempts. Try again later."
          : "Invalid credentials",
      });
      return;
    }

    await clearAdminLoginAttempts(db, attemptKey);
    const token = createSessionToken(
      {
        username: row.username as string,
        exp: Math.floor(Date.now() / 1000) + 86400 * 30,
        ...{ jti: crypto.randomUUID() },
      },
      row.jwt_secret as string,
    );

    res.setHeader("Set-Cookie", createAdminSessionCookie(token));
    res.json({
      success: true,
      username: row.username,
    });
  } catch (error: any) {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

apiRouter.get(
  "/auth/me",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const username = (req as any).adminUser;
      const db = getDbClient();
      const configResult = await db.execute(
        "SELECT ed25519_public_key, r2_config_json FROM admin_config LIMIT 1",
      );
      const row = configResult.rows[0];

      res.json({
        authenticated: true,
        username,
        publicKeyPem: row ? row.ed25519_public_key : null,
        r2Configured: row && row.r2_config_json ? true : false,
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.post(
  "/auth/update-credentials",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { currentPassword, newUsername, newPassword } = req.body;
      if (
        newPassword !== undefined &&
        (typeof newPassword !== "string" || newPassword.length < 12)
      ) {
        res
          .status(400)
          .json({ error: "Password must be at least 12 characters" });
        return;
      }
      const db = getDbClient();
      const configResult = await db.execute(
        "SELECT id, username, password_hash, jwt_secret FROM admin_config LIMIT 1",
      );

      if (configResult.rows.length === 0) {
        res.status(400).json({ error: "Admin config not found" });
        return;
      }

      const row = configResult.rows[0];
      const isCurrentValid = verifyPassword(
        currentPassword,
        row.password_hash as string,
      );
      if (!isCurrentValid) {
        res.status(401).json({ error: "Current password incorrect" });
        return;
      }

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
          ...{ jti: crypto.randomUUID() },
        },
        newJwtSecret,
      );

      res.setHeader("Set-Cookie", createAdminSessionCookie(token));
      res.json({
        success: true,
        username: targetUsername,
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// -------------------------------------------------------------
// APPLICATIONS MANAGEMENT (MULTI-APP SCOPING)
// -------------------------------------------------------------

apiRouter.get(
  "/apps",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      const { search, status, limit = "50", offset = "0" } = req.query;

      let query = `
      SELECT a.*,
        (SELECT COUNT(*) FROM licenses l WHERE l.app_id = a.id) as licenses_count
      FROM apps a
      WHERE 1=1
    `;
      const args: any[] = [];

      if (search && typeof search === "string" && search.trim()) {
        query += ` AND (a.app_slug LIKE ? OR a.display_name LIKE ? OR a.description LIKE ?)`;
        const term = `%${search.trim()}%`;
        args.push(term, term, term);
      }

      if (status && typeof status === "string" && status !== "all") {
        query += ` AND a.status = ?`;
        args.push(status);
      }

      query += ` ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`;
      args.push(Number(limit), Number(offset));

      const result = await db.execute({ sql: query, args });

      let countQuery = `SELECT COUNT(*) as total FROM apps a WHERE 1=1`;
      const countArgs: any[] = [];
      if (search && typeof search === "string" && search.trim()) {
        countQuery += ` AND (a.app_slug LIKE ? OR a.display_name LIKE ? OR a.description LIKE ?)`;
        const term = `%${search.trim()}%`;
        countArgs.push(term, term, term);
      }
      if (status && typeof status === "string" && status !== "all") {
        countQuery += ` AND a.status = ?`;
        countArgs.push(status);
      }

      const countResult = await db.execute({
        sql: countQuery,
        args: countArgs,
      });
      const total = Number(countResult.rows[0].total || 0);

      res.json({
        apps: result.rows,
        total,
        limit: Number(limit),
        offset: Number(offset),
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.post(
  "/apps",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const {
        app_slug,
        display_name,
        min_version = "1.0.0",
        description = "",
      } = req.body;

      if (!app_slug || !display_name) {
        res
          .status(400)
          .json({ error: "App name (slug) and Display Name are required" });
        return;
      }

      const sanitizedSlug = app_slug
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "_");

      const db = getDbClient();

      // Check if slug exists
      const existing = await db.execute({
        sql: "SELECT id FROM apps WHERE app_slug = ? LIMIT 1",
        args: [sanitizedSlug],
      });

      if (existing.rows.length > 0) {
        res.status(400).json({
          error: `App with identifier "${sanitizedSlug}" already exists`,
        });
        return;
      }

      const id = "app_" + crypto.randomBytes(6).toString("hex");
      const appSecret = "sec_" + crypto.randomBytes(16).toString("hex");
      const now = Date.now();

      await db.execute({
        sql: `INSERT INTO apps (id, app_slug, display_name, min_version, status, app_secret, description, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
        args: [
          id,
          sanitizedSlug,
          display_name.trim(),
          (min_version || "1.0.0").trim(),
          appSecret,
          description.trim() || null,
          now,
          now,
        ],
      });

      res.json({
        success: true,
        app: {
          id,
          app_slug: sanitizedSlug,
          display_name: display_name.trim(),
          min_version: (min_version || "1.0.0").trim(),
          status: "active",
          app_secret: appSecret,
          description,
          device_lease_seconds: DEFAULT_DEVICE_LEASE_SECONDS,
          ping_interval_seconds: DEFAULT_PING_INTERVAL_SECONDS,
          offline_grace_seconds: DEFAULT_OFFLINE_GRACE_SECONDS,
          realtime_websocket_enabled: 0,
          keep_login_on_network_error: 0,
          created_at: now,
          updated_at: now,
          licenses_count: 0,
        },
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.patch(
  "/apps/:id",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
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
      } = req.body;
      const db = getDbClient();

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
        res.status(400).json({ error: 'Realtime policy fields must be booleans' });
        return;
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
          args: [id],
        });
        if (current.rows.length === 0) {
          res.status(404).json({ error: "App not found" });
          return;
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
          res.status(400).json({
            error:
              "Device lease must exceed heartbeat interval, offline grace, and heartbeat timeout; interval must be 60-1200 seconds and grace 0-3600 seconds",
          });
          return;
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
        res.status(400).json({ error: "No fields to update" });
        return;
      }

      fields.push("updated_at = ?");
      args.push(Date.now());
      args.push(id);

      await db.execute({
        sql: `UPDATE apps SET ${fields.join(", ")} WHERE id = ?`,
        args,
      });

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.delete(
  "/apps/:id",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const db = getDbClient();

      // Detach app_id from any linked licenses
      await db.execute({
        sql: "UPDATE licenses SET app_id = NULL WHERE app_id = ?",
        args: [id],
      });
      await db.execute({ sql: "DELETE FROM apps WHERE id = ?", args: [id] });

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.post(
  "/apps/bulk-action",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { ids, action } = req.body;
      if (!Array.isArray(ids) || ids.length === 0) {
        res.status(400).json({ error: "No app IDs provided" });
        return;
      }

      const db = getDbClient();
      const placeholders = ids.map(() => "?").join(",");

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
          sql: `UPDATE apps SET status = 'inactive', updated_at = ${Date.now()} WHERE id IN (${placeholders})`,
          args: ids,
        });
      } else if (action === "activate") {
        await db.execute({
          sql: `UPDATE apps SET status = 'active', updated_at = ${Date.now()} WHERE id IN (${placeholders})`,
          args: ids,
        });
      }

      res.json({ success: true, affected: ids.length });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Download Client Configuration File
apiRouter.get(
  "/apps/:id/config",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const db = getDbClient();

      const [appRes, configRes] = await Promise.all([
        db.execute({
          sql: "SELECT * FROM apps WHERE id = ? LIMIT 1",
          args: [id],
        }),
        db.execute("SELECT ed25519_public_key FROM admin_config LIMIT 1"),
      ]);

      if (appRes.rows.length === 0) {
        res.status(404).json({ error: "App not found" });
        return;
      }

      const app = appRes.rows[0];
      const publicKeyPem =
        configRes.rows.length > 0
          ? (configRes.rows[0].ed25519_public_key as string)
          : "";

      const protocol = req.headers["x-forwarded-proto"] || req.protocol;
      const host = req.get("host") || "localhost:3000";
      const serverUrl = process.env.APP_URL || `${protocol}://${host}`;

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
        useWebSocket: Number(app.realtime_websocket_enabled ?? 0) === 1,
        public_key_pem: publicKeyPem,
        generated_at: new Date().toISOString(),
      };

      res.setHeader("Content-Type", "application/json");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${app.app_slug}_vcon_config.json"`,
      );
      res.send(JSON.stringify(clientConfig, null, 2));
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// -------------------------------------------------------------
// LICENSES MANAGEMENT (ADMIN)
// -------------------------------------------------------------

// LG-01A: Admin-only Group names are labels, not an authentication/tenant boundary.
function normalizedLicenseGroupName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.trim().replace(/\s+/g, " ");
  return name.length > 0 && name.length <= 80 && !/[\u0000-\u001f\u007f]/.test(name)
    ? name : null;
}

apiRouter.get("/license-groups", requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const db = getDbClient();
    const result = await db.execute(`SELECT g.id, g.name, g.created_at, g.updated_at,
      g.archived_at, COUNT(l.id) AS license_count FROM license_groups g
      LEFT JOIN licenses l ON l.group_id = g.id
      GROUP BY g.id, g.name, g.created_at, g.updated_at, g.archived_at
      ORDER BY CASE WHEN g.archived_at IS NULL THEN 0 ELSE 1 END, g.name, g.id`);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ groups: result.rows });
  } catch {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

apiRouter.post("/license-groups", requireAdminAuth, async (req: Request, res: Response) => {
  const name = normalizedLicenseGroupName(req.body?.name);
  if (!name) { res.status(400).json({ error: "Group name must be 1–80 printable characters" }); return; }
  try {
    const db = getDbClient();
    const nameKey = name.toLowerCase();
    const duplicate = await db.execute({ sql: "SELECT id FROM license_groups WHERE name_key = ? LIMIT 1", args: [nameKey] });
    if (duplicate.rows.length) { res.status(409).json({ error: "Group name already exists" }); return; }
    const now = Date.now();
    const group = { id: "grp_" + crypto.randomBytes(12).toString("hex"), name, created_at: now, updated_at: now, archived_at: null, license_count: 0 };
    await db.execute({
      sql: "INSERT INTO license_groups (id, name, name_key, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, NULL)",
      args: [group.id, name, nameKey, now, now],
    });
    res.status(201).json({ success: true, group });
  } catch (error: any) {
    res.status(/unique|duplicate/i.test(String(error?.message)) ? 409 : 500).json({
      error: /unique|duplicate/i.test(String(error?.message)) ? "Group name already exists" : SAFE_SERVER_ERROR,
    });
  }
});

apiRouter.patch("/license-groups/:id", requireAdminAuth, async (req: Request, res: Response) => {
  const name = normalizedLicenseGroupName(req.body?.name);
  if (!name) { res.status(400).json({ error: "Group name must be 1–80 printable characters" }); return; }
  try {
    const db = getDbClient();
    const active = await db.execute({ sql: "SELECT id FROM license_groups WHERE id = ? AND archived_at IS NULL", args: [req.params.id] });
    if (!active.rows.length) { res.status(404).json({ error: "Active group not found" }); return; }
    const nameKey = name.toLowerCase();
    const duplicate = await db.execute({ sql: "SELECT id FROM license_groups WHERE name_key = ? AND id <> ? LIMIT 1", args: [nameKey, req.params.id] });
    if (duplicate.rows.length) { res.status(409).json({ error: "Group name already exists" }); return; }
    await db.execute({ sql: "UPDATE license_groups SET name = ?, name_key = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL", args: [name, nameKey, Date.now(), req.params.id] });
    res.json({ success: true });
  } catch (error: any) {
    res.status(/unique|duplicate/i.test(String(error?.message)) ? 409 : 500).json({
      error: /unique|duplicate/i.test(String(error?.message)) ? "Group name already exists" : SAFE_SERVER_ERROR,
    });
  }
});

apiRouter.delete("/license-groups/:id", requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const db = getDbClient();
    const found = await db.execute({ sql: "SELECT id FROM license_groups WHERE id = ?", args: [req.params.id] });
    if (!found.rows.length) { res.status(404).json({ error: "Group not found" }); return; }
    await db.execute({
      sql: "UPDATE license_groups SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
      args: [Date.now(), Date.now(), req.params.id],
    });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

apiRouter.get(
  "/licenses",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      const {
        search,
        status,
        tier,
        app_id,
        group_id,
        limit = "50",
        offset = "0",
      } = req.query;

      let query = `
      SELECT l.*,
        a.display_name as app_name,
        a.app_slug as app_slug,
        g.name as group_name,
        (SELECT COUNT(*) FROM devices d WHERE d.license_id = l.id AND d.status = 'active') AS bound_devices_count
      FROM licenses l
      LEFT JOIN apps a ON l.app_id = a.id
      LEFT JOIN license_groups g ON g.id = l.group_id
      WHERE 1=1
    `;
      const args: any[] = [];

      if (search && typeof search === "string" && search.trim()) {
        query += ` AND (l.key LIKE ? OR l.customer_name LIKE ? OR l.customer_email LIKE ? OR l.notes LIKE ?)`;
        const term = `%${search.trim()}%`;
        args.push(term, term, term, term);
      }

      if (status && typeof status === "string" && status !== "all") {
        query += ` AND l.status = ?`;
        args.push(status);
      }

      if (tier && typeof tier === "string" && tier !== "all") {
        query += ` AND l.tier = ?`;
        args.push(tier);
      }

      if (app_id && typeof app_id === "string" && app_id !== "all") {
        if (app_id === "global") {
          query += ` AND l.app_id IS NULL`;
        } else {
          query += ` AND l.app_id = ?`;
          args.push(app_id);
        }
      }

      if (typeof group_id === "string" && group_id !== "all") {
        if (group_id === "unassigned") query += " AND l.group_id IS NULL";
        else { query += " AND l.group_id = ?"; args.push(group_id); }
      }

      query += ` ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`;
      args.push(Number(limit), Number(offset));

      const result = await db.execute({ sql: query, args });

      // Count total matching
      let countQuery = `SELECT COUNT(*) as total FROM licenses l WHERE 1=1`;
      const countArgs: any[] = [];
      if (search && typeof search === "string" && search.trim()) {
        countQuery += ` AND (l.key LIKE ? OR l.customer_name LIKE ? OR l.customer_email LIKE ? OR l.notes LIKE ?)`;
        const term = `%${search.trim()}%`;
        countArgs.push(term, term, term, term);
      }
      if (status && typeof status === "string" && status !== "all") {
        countQuery += ` AND l.status = ?`;
        countArgs.push(status);
      }
      if (tier && typeof tier === "string" && tier !== "all") {
        countQuery += ` AND l.tier = ?`;
        countArgs.push(tier);
      }
      if (app_id && typeof app_id === "string" && app_id !== "all") {
        if (app_id === "global") {
          countQuery += ` AND l.app_id IS NULL`;
        } else {
          countQuery += ` AND l.app_id = ?`;
          countArgs.push(app_id);
        }
      }

      if (typeof group_id === "string" && group_id !== "all") {
        if (group_id === "unassigned") countQuery += " AND l.group_id IS NULL";
        else { countQuery += " AND l.group_id = ?"; countArgs.push(group_id); }
      }

      const countResult = await db.execute({
        sql: countQuery,
        args: countArgs,
      });
      const total = Number(countResult.rows[0].total || 0);

      res.json({
        licenses: result.rows,
        total,
        limit: Number(limit),
        offset: Number(offset),
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Single license creation
apiRouter.post(
  "/licenses",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const {
        key,
        prefix = "VCON",
        tier = "Standard",
        app_id = null,
        device_limit = 1,
        validity_type = "lifetime", // 'hourly' | 'daily' | 'lifetime'
        validity_value = 0,
        customer_name = "",
        customer_email = "",
        notes = "",
        expires_at = null,
      } = req.body;

      const db = getDbClient();
      const finalKey = key
        ? key.trim().toUpperCase()
        : generateLicenseKey(prefix);
      const pin = generateLicensePin();
      const id = "lic_" + crypto.randomBytes(8).toString("hex");
      const now = Date.now();

      let computedExpiresAt = expires_at;

      await db.execute({
        sql: `INSERT INTO licenses (
        id, key, status, tier, app_id, device_limit, validity_type, validity_value,
        activated_at, expires_at, created_at, customer_name, customer_email, notes, pin
      ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
        args: [
          id,
          finalKey,
          tier,
          app_id ? app_id.trim() : null,
          Number(device_limit),
          validity_type,
          Number(validity_value),
          computedExpiresAt,
          now,
          customer_name || null,
          customer_email || null,
          notes || null,
          pin,
        ],
      });

      res.json({
        success: true,
        license: {
          id,
          key: finalKey,
          pin,
          status: "active",
          tier,
          app_id: app_id || null,
          device_limit: Number(device_limit),
          validity_type,
          validity_value: Number(validity_value),
          created_at: now,
          customer_name,
          customer_email,
          notes,
        },
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Bulk license generation with optional Cloudflare R2 backup
apiRouter.post(
  "/licenses/bulk",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const {
        count = 10,
        prefix = "VCON",
        tier = "Standard",
        app_id = null,
        device_limit = 1,
        validity_type = "lifetime",
        validity_value = 0,
        notes = "Bulk Generated",
        pin,
        group_id = null,
        backupToR2 = false,
      } = req.body;

      // Reject invalid/archived groups BEFORE creating licenses or preparing backup.
      if (group_id !== null && (typeof group_id !== "string" || !/^grp_[a-f0-9]{24}$/.test(group_id))) {
        res.status(400).json({ error: "Invalid license group" });
        return;
      }
      if (group_id !== null) {
        const matching = await getDbClient().execute({
          sql: "SELECT id FROM license_groups WHERE id = ? AND archived_at IS NULL",
          args: [group_id],
        });
        if (!matching.rows.length) {
          res.status(400).json({ error: "Active license group not found" });
          return;
        }
      }

      const totalCount = Math.min(Math.max(Number(count) || 1, 1), 2000);
      const db = getDbClient();
      const now = Date.now();
      const backupRequested = Boolean(req.body.backupToStorage ?? backupToR2);
      const backupStorage = backupRequested ? await loadStorage(db) : null;
      if (backupStorage && !backupStorage.privateBackupsConfigured) {
        res.status(400).json({ error: "Configure private backup storage before generating a backup", code: "PRIVATE_STORAGE_NOT_CONFIGURED" });
        return;
      }
      const batchPin =
        pin && pin.toString().length === 4
          ? pin.toString()
          : generateLicensePin();
      const generatedKeys: string[] = [];
      const generatedRows: any[] = [];

      const statements: any[] = [];

      for (let i = 0; i < totalCount; i++) {
        const key = generateLicenseKey(prefix);
        const id = "lic_" + crypto.randomBytes(8).toString("hex");
        generatedKeys.push(key);

        generatedRows.push({
          id,
          key,
          pin: batchPin,
          status: "active",
          tier,
          app_id: app_id || null,
          device_limit: Number(device_limit),
          validity_type,
          validity_value: Number(validity_value),
          created_at: now,
          notes,
        });

        const baseArgs = [
          id, key, tier, app_id ? app_id.trim() : null, Number(device_limit),
          validity_type, Number(validity_value), now, notes, batchPin,
        ];
        statements.push(group_id ? {
          sql: `INSERT INTO licenses (
            id, key, status, tier, app_id, device_limit, validity_type, validity_value,
            activated_at, expires_at, created_at, notes, pin, group_id
          ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
          args: [...baseArgs, group_id],
        } : {
          sql: `INSERT INTO licenses (
          id, key, status, tier, app_id, device_limit, validity_type, validity_value,
          activated_at, expires_at, created_at, notes, pin
        ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
          args: baseArgs,
        });
      }

      // Execute in chunked batches (200 statements per chunk) for safe, high-speed execution
      for (let i = 0; i < statements.length; i += 200) {
        await db.batch(statements.slice(i, i + 200));
      }

      // Prepare CSV data
      let csvContent =
        "key,pin,tier,app_id,device_limit,validity_type,validity_value,created_at,notes\n";
      generatedRows.forEach((r) => {
        csvContent += `"${r.key}","${batchPin}","${r.tier}","${r.app_id || "GLOBAL"}",${r.device_limit},"${r.validity_type}",${r.validity_value},"${new Date(r.created_at).toISOString()}","${r.notes}"\n`;
      });

      let r2UploadResult: Awaited<ReturnType<typeof saveBackup>> | null = null;
      let backupError: ReturnType<typeof backupFailure> | null = null;
      if (backupStorage) {
        try { r2UploadResult = await saveBackup(db, backupStorage, csvContent, totalCount, now); }
        catch (error) { backupError = backupFailure(error); }
      }

      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        success: true,
        count: totalCount,
        pin: batchPin,
        keys: generatedKeys,
        csv: csvContent,
        r2Backup: r2UploadResult,
        backup: r2UploadResult,
        backupError,
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Update license
apiRouter.patch(
  "/licenses/:id",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const {
        status,
        tier,
        app_id,
        device_limit,
        expires_at,
        notes,
        customer_name,
        customer_email,
        pin,
      } = req.body;
      const db = getDbClient();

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
      if (pin !== undefined) {
        fields.push("pin = ?");
        args.push(pin ? String(pin).trim() : null);
      }

      if (fields.length === 0) {
        res.status(400).json({ error: "No fields to update" });
        return;
      }

      args.push(id);
      await db.execute({
        sql: `UPDATE licenses SET ${fields.join(", ")} WHERE id = ?`,
        args,
      });

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Delete single license
apiRouter.delete(
  "/licenses/:id",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const db = getDbClient();

      await deleteBoundDevicesForLicenses(db, [id]);
      await db.execute({
        sql: "DELETE FROM licenses WHERE id = ?",
        args: [id],
      });

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Bulk Action (Revoke, Delete, Suspend, Extend)
apiRouter.post(
  "/licenses/bulk-action",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { ids, action, extendDays } = req.body;
      if (!Array.isArray(ids) || ids.length === 0) {
        res.status(400).json({ error: "No license IDs provided" });
        return;
      }

      const db = getDbClient();
      const placeholders = ids.map(() => "?").join(",");

      if (action === "delete") {
        await deleteBoundDevicesForLicenses(db, ids);
        await db.execute({
          sql: `DELETE FROM licenses WHERE id IN (${placeholders})`,
          args: ids,
        });
      } else if (action === "revoke") {
        await db.execute({
          sql: `UPDATE licenses SET status = 'revoked' WHERE id IN (${placeholders})`,
          args: ids,
        });
      } else if (action === "suspend") {
        await db.execute({
          sql: `UPDATE licenses SET status = 'suspended' WHERE id IN (${placeholders})`,
          args: ids,
        });
      } else if (action === "activate") {
        await db.execute({
          sql: `UPDATE licenses SET status = 'active' WHERE id IN (${placeholders})`,
          args: ids,
        });
      } else if (action === "reset") {
        await deleteBoundDevicesForLicenses(db, ids);
      } else if (action === "extend" && extendDays) {
        const extraMs = Number(extendDays) * 86400 * 1000;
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

      res.json({ success: true, affected: ids.length });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Commit device deletion before closing precisely those already bound WSS sessions.
async function deleteBoundDevicesForLicenses(
  db: ReturnType<typeof getDbClient>, licenseIds: string[],
): Promise<void> {
  const unique = [...new Set(licenseIds)];
  if (unique.length === 0) return;
  const placeholders = unique.map(() => "?").join(",");
  const tx = await db.transaction("write");
  let deviceIds: string[] = [];
  try {
    for (const id of [...unique].sort()) await tx.lockLicense?.(id);
    const existing = await tx.execute({
      sql: "SELECT id FROM devices WHERE license_id IN (" + placeholders + ")",
      args: unique,
    });
    deviceIds = existing.rows.map(row => String(row.id));
    await tx.execute({
      sql: "DELETE FROM devices WHERE license_id IN (" + placeholders + ")",
      args: unique,
    });
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
  for (const deviceId of deviceIds) closeRealtimeDeviceSessions(deviceId);
}

// Get devices for a specific license
apiRouter.get(
  "/licenses/:id/devices",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const db = getDbClient();
      const result = await db.execute({
        sql: "SELECT * FROM devices WHERE license_id = ? ORDER BY first_bound_at DESC",
        args: [id],
      });

      res.json({ devices: result.rows });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// SDK-STAT-01: per-license private readout, separate from legacy device JSON.
apiRouter.get("/licenses/:id/device-stats", requireAdminAuth, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.json({ devices: await getLicenseDeviceStats(getDbClient(), String(req.params.id)) });
  } catch {
    res.status(503).json({ code: "DEVICE_STATS_UNAVAILABLE" });
  }
});

// Unbind/Reset all devices for a license
apiRouter.delete(
  "/licenses/:id/devices",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const db = getDbClient();
      await deleteBoundDevicesForLicenses(db, [id]);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// -------------------------------------------------------------
// GLOBAL DEVICES MANAGEMENT (ADMIN)
// -------------------------------------------------------------

// WS-04: authorized read-only presence, separate from database-bound counts.
// Admin sessions only; public license/API-key clients never gain report access.
apiRouter.get(
  "/realtime/presence",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const appId = req.query.app_id;
    const requestedIds = req.query.device_ids;
    const safeId = (value: string) => /^[A-Za-z0-9_-]{1,128}$/.test(value);
    if (appId !== undefined && (typeof appId !== "string" || !safeId(appId))) {
      res.status(400).json({ code: "INVALID_APP_SCOPE" });
      return;
    }
    if (requestedIds !== undefined &&
        (typeof requestedIds !== "string" || requestedIds.length > 8192)) {
      res.status(400).json({ code: "INVALID_DEVICE_SCOPE" });
      return;
    }
    const ids = requestedIds ? requestedIds.split(",") : [];
    if (ids.length > 100 || ids.some(id => !safeId(id))) {
      res.status(400).json({ code: "INVALID_DEVICE_SCOPE" });
      return;
    }
    try {
      res.json(await getRealtimePresenceReport(getDbClient(), {
        appId: typeof appId === "string" ? appId : undefined,
        deviceIds: ids,
      }));
    } catch {
      res.status(503).json({ code: "REALTIME_REPORT_UNAVAILABLE" });
    }
  },
);

// LM-P03: add-only, admin-authenticated, read-only, redacted app device drilldown.
// Deliberately independent of the legacy global /devices response contract.
apiRouter.get(
  "/monitoring/devices",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const appId = req.query.app_id;
    const rawLimit = req.query.limit ?? "25";
    const rawOffset = req.query.offset ?? "0";
    const numberPattern = /^(0|[1-9][0-9]*)$/;
    if (typeof appId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(appId) ||
        typeof rawLimit !== "string" || !numberPattern.test(rawLimit) ||
        typeof rawOffset !== "string" || !numberPattern.test(rawOffset)) {
      res.status(400).json({ code: "INVALID_MONITORING_DEVICE_FILTER" });
      return;
    }
    const limit = Number(rawLimit);
    const offset = Number(rawOffset);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 25 ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) {
      res.status(400).json({ code: "INVALID_MONITORING_DEVICE_FILTER" });
      return;
    }
    try {
      const db = getDbClient();
      const now = Date.now();
      const from = " FROM devices d JOIN licenses l ON d.license_id = l.id" +
        " JOIN apps a ON l.app_id = a.id";
      const where = " WHERE l.app_id = ? AND d.status = 'active' AND l.status = 'active'" +
        " AND (l.expires_at IS NULL OR l.expires_at > ?) AND a.status = 'active'";
      const args = [appId, now];
      const counted = await db.execute({
        sql: "SELECT COUNT(*) AS total" + from + where,
        args,
      });
      const selected = await db.execute({
        sql: "SELECT d.id AS id, d.device_name AS device_name," +
          " d.last_ping_at AS last_ping_at," +
          " COALESCE(a.device_lease_seconds, 7200) AS lease_seconds" +
          from + where + " ORDER BY d.last_ping_at DESC, d.id DESC LIMIT ? OFFSET ?",
        args: [...args, limit, offset],
      });
      const rawRows = selected.rows;
      const deviceIds = rawRows.map(row => String(row.id));
      // Existing presence helper returns ONLY the explicitly requested IDs.
      const report = await getRealtimePresenceReport(db, { appId, deviceIds });
      const snapshotFresh = report.scope === appId &&
        Number.isFinite(report.observedAt) &&
        report.observedAt > 0 &&
        Math.abs(Date.now() - report.observedAt) < 60_000;
      const socketIds = new Set(snapshotFresh && report.transportEnabled
        ? report.connectedDeviceIds.filter(id => deviceIds.includes(id))
        : []);
      const devices = rawRows.map(row => {
        const id = String(row.id);
        const rawPing = row.last_ping_at;
        const lastPingAt = rawPing === null || rawPing === undefined ||
          !Number.isFinite(Number(rawPing)) || Number(rawPing) <= 0
          ? null : Number(rawPing);
        const lease = Number(row.lease_seconds);
        const leaseSignal: "recent" | "stale" | "unknown" =
          lastPingAt === null || lastPingAt > now + 5_000 ||
          !Number.isFinite(lease) || lease <= 0
            ? "unknown"
            : lastPingAt <= now - lease * 1000 ? "stale" : "recent";
        return {
          id,
          deviceName: typeof row.device_name === "string" && row.device_name.trim()
            ? row.device_name.slice(0, 160) : "Unnamed device",
          lastPingAt,
          wsConnected: snapshotFresh && report.transportEnabled
            ? socketIds.has(id) : null,
          leaseSignal,
        };
      });
      res.json({
        appId,
        observedAt: snapshotFresh ? report.observedAt : now,
        total: Number(counted.rows[0]?.total ?? 0),
        limit,
        offset,
        devices,
      });
    } catch {
      res.status(503).json({ code: "MONITORING_DEVICES_UNAVAILABLE" });
    }
  },
);

apiRouter.get(
  "/devices",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      const { search, limit = "50", offset = "0" } = req.query;
      const pageLimit = typeof limit === "string" && /^\d+$/.test(limit) ? Number(limit) : NaN;
      const pageOffset = typeof offset === "string" && /^\d+$/.test(offset) ? Number(offset) : NaN;
      if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 100 ||
          !Number.isSafeInteger(pageOffset) || pageOffset < 0 || pageOffset > 1_000_000 ||
          (search !== undefined && (typeof search !== "string" || search.length > 160))) {
        res.status(400).json({ code: "INVALID_DEVICE_PAGINATION" });
        return;
      }

      let query = `
      SELECT d.*, l.key as license_key, l.tier as license_tier, l.status as license_status, l.customer_name,
             a.display_name as app_name, a.app_slug as app_slug
      FROM devices d
      JOIN licenses l ON d.license_id = l.id
      LEFT JOIN apps a ON l.app_id = a.id
      WHERE 1=1
    `;
      const args: any[] = [];

      if (search && typeof search === "string" && search.trim()) {
        query += ` AND (d.hwid LIKE ? OR d.device_name LIKE ? OR d.ip_address LIKE ? OR l.key LIKE ?)`;
        const term = `%${search.trim()}%`;
        args.push(term, term, term, term);
      }

      query += ` ORDER BY d.last_ping_at DESC LIMIT ? OFFSET ?`;
      args.push(pageLimit, pageOffset);

      const result = await db.execute({ sql: query, args });

      let countQuery = `
      SELECT COUNT(*) as total
      FROM devices d
      JOIN licenses l ON d.license_id = l.id
      WHERE 1=1
    `;
      const countArgs: any[] = [];
      if (search && typeof search === "string" && search.trim()) {
        countQuery += ` AND (d.hwid LIKE ? OR d.device_name LIKE ? OR d.ip_address LIKE ? OR l.key LIKE ?)`;
        const term = `%${search.trim()}%`;
        countArgs.push(term, term, term, term);
      }

      const countResult = await db.execute({
        sql: countQuery,
        args: countArgs,
      });

      res.json({
        devices: result.rows,
        total: Number(countResult.rows[0].total || 0),
        serverTime: Date.now(),
        serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.delete(
  "/devices/:id",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const db = getDbClient();
      await db.execute({ sql: "DELETE FROM devices WHERE id = ?", args: [id] });
      // Close only AFTER the admin's trusted device unbind has committed.
      closeRealtimeDeviceSessions(id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Restricted consumer-backend membership check; intentionally separate from mutable SDK validation.
apiRouter.all(PUBLIC_LICENSE_CHECK_PATH, async (req: Request, res: Response) => {
  const result = await runRestrictedPublicLicenseCheck({
    db: getDbClient(),
    enabled: process.env.PUBLIC_LICENSE_CHECK_ENABLED,
    rateSecret: process.env.PUBLIC_LICENSE_CHECK_RATE_SECRET,
    clientIp: req.ip || req.socket?.remoteAddress || "unknown",
    authorization: req.headers.authorization,
    origin: req.headers.origin,
    claimedToolOrigin: req.headers["x-licenx-tool-origin"] as string | undefined,
    contentType: req.headers["content-type"],
    input: req.body,
    method: req.method,
  });
  // The legacy server's permissive CORS must not apply to this private server-to-server route.
  res.removeHeader("Access-Control-Allow-Origin");
  for (const [key, value] of Object.entries(result.headers)) res.setHeader(key, value);
  res.status(result.status).json(result.body);
});

// -------------------------------------------------------------
// USER PUBLIC SELF-SERVICE & LICENSE CONTROL PORTAL
// -------------------------------------------------------------

// 1. Quick Check: returns status, device_limit, active_device_count only
apiRouter.post(
  "/v1/user/license/check",
  async (req: Request, res: Response) => {
    try {
      const { license_key } = req.body;
      if (!license_key || typeof license_key !== "string") {
        res.status(400).json({ error: "License key is required" });
        return;
      }

      const db = getDbClient();
      if (!(await isPublicAccessEnabled(db, "allowPublicCheck"))) {
        res.status(403).json({ error: "Public license check is disabled." });
        return;
      }

      const result = await db.execute({
        sql: `SELECT id, status, device_limit, expires_at,
            (SELECT COUNT(*) FROM devices d WHERE d.license_id = l.id AND d.status = 'active') as active_device_count
            FROM licenses l WHERE UPPER(l.key) = ? LIMIT 1`,
        args: [license_key.trim().toUpperCase()],
      });

      if (result.rows.length === 0) {
        res.status(404).json({ error: "License key not found" });
        return;
      }

      const row = result.rows[0];
      const now = Date.now();
      let currentStatus = row.status as string;
      if (
        row.expires_at &&
        now > Number(row.expires_at) &&
        currentStatus === "active"
      ) {
        currentStatus = "expired";
        await db.execute({
          sql: "UPDATE licenses SET status = 'expired' WHERE id = ?",
          args: [row.id],
        });
      }

      res.json({
        status: currentStatus,
        device_limit: Number(row.device_limit),
        active_device_count: Number(row.active_device_count || 0),
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// 2. Control Open: requires license_key & 4-digit PIN -> returns full analysis & devices
apiRouter.post("/v1/user/control/open", async (req: Request, res: Response) => {
  try {
    const { license_key, pin } = req.body;
    if (!license_key || !pin) {
      res
        .status(400)
        .json({ error: "License key and 4-digit PIN are required" });
      return;
    }

    const db = getDbClient();
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const rateLimit = await getUserControlPinRateLimit(
      db,
      license_key,
      clientIp,
    );
    if (rateLimit.blocked) {
      res.setHeader("Retry-After", String(rateLimit.retryAfterSeconds));
      res
        .status(429)
        .json({ error: "Too many incorrect PIN attempts. Try again later." });
      return;
    }

    const result = await db.execute({
      sql: `SELECT l.*, a.display_name as app_name, a.app_slug as app_slug
            FROM licenses l
            LEFT JOIN apps a ON l.app_id = a.id
            WHERE UPPER(l.key) = ? LIMIT 1`,
      args: [license_key.trim().toUpperCase()],
    });

    if (result.rows.length === 0) {
      res.status(404).json({ error: "License key not found" });
      return;
    }

    const license = result.rows[0];
    if (!license.pin || String(license.pin).trim() !== String(pin).trim()) {
      const updatedRateLimit = await recordFailedUserControlPinAttempt(
        db,
        license_key,
        clientIp,
      );
      if (updatedRateLimit.blocked) {
        res.setHeader(
          "Retry-After",
          String(updatedRateLimit.retryAfterSeconds),
        );
        res
          .status(429)
          .json({ error: "Too many incorrect PIN attempts. Try again later." });
        return;
      }
      res.status(403).json({ error: "Incorrect PIN. Access denied." });
      return;
    }

    const finalRateLimitCheck = await getUserControlPinRateLimit(
      db,
      license_key,
      clientIp,
    );
    if (finalRateLimitCheck.blocked) {
      res.setHeader(
        "Retry-After",
        String(finalRateLimitCheck.retryAfterSeconds),
      );
      res
        .status(429)
        .json({ error: "Too many incorrect PIN attempts. Try again later." });
      return;
    }
    await clearUserControlPinAttempts(db, license_key, clientIp);
    const now = Date.now();
    let currentStatus = license.status as string;
    if (
      license.expires_at &&
      now > Number(license.expires_at) &&
      currentStatus === "active"
    ) {
      currentStatus = "expired";
      await db.execute({
        sql: "UPDATE licenses SET status = 'expired' WHERE id = ?",
        args: [license.id],
      });
    }

    // Fetch ONLY active bound devices
    const devicesResult = await db.execute({
      sql: `SELECT id, hwid, device_name, os_info, ip_address, first_bound_at, last_ping_at, status
            FROM devices WHERE license_id = ? AND status = 'active' ORDER BY last_ping_at DESC, first_bound_at DESC`,
      args: [license.id],
    });

    res.json({
      license: {
        id: license.id,
        key: license.key,
        status: currentStatus,
        tier: license.tier,
        app_name: license.app_name || null,
        app_slug: license.app_slug || (license.app_id ? "app" : "global"),
        device_limit: Number(license.device_limit),
        validity_type: license.validity_type,
        validity_value: Number(license.validity_value),
        created_at: Number(license.created_at),
        activated_at: license.activated_at
          ? Number(license.activated_at)
          : null,
        expires_at: license.expires_at ? Number(license.expires_at) : null,
        customer_name: license.customer_name || null,
        customer_email: license.customer_email || null,
        bound_devices_count: devicesResult.rows.length,
      },
      devices: devicesResult.rows,
    });
  } catch (error: any) {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

// 3. Control Reset: requires license_key & 4-digit PIN -> logs out all devices and resets slots
apiRouter.post(
  "/v1/user/control/reset",
  async (req: Request, res: Response) => {
    try {
      const { license_key, pin } = req.body;
      if (!license_key || !pin) {
        res
          .status(400)
          .json({ error: "License key and 4-digit PIN are required" });
        return;
      }

      const db = getDbClient();
      if (!(await isPublicAccessEnabled(db, "allowPublicReset"))) {
        res
          .status(403)
          .json({ error: "Self-service device reset is disabled." });
        return;
      }

      const clientIp = req.ip || req.socket.remoteAddress || "unknown";
      const rateLimit = await getUserControlPinRateLimit(
        db,
        license_key,
        clientIp,
      );
      if (rateLimit.blocked) {
        res.setHeader("Retry-After", String(rateLimit.retryAfterSeconds));
        res
          .status(429)
          .json({ error: "Too many incorrect PIN attempts. Try again later." });
        return;
      }

      const result = await db.execute({
        sql: `SELECT id, pin, key FROM licenses WHERE UPPER(key) = ? LIMIT 1`,
        args: [license_key.trim().toUpperCase()],
      });

      if (result.rows.length === 0) {
        res.status(404).json({ error: "License key not found" });
        return;
      }

      const license = result.rows[0];
      if (!license.pin || String(license.pin).trim() !== String(pin).trim()) {
        const updatedRateLimit = await recordFailedUserControlPinAttempt(
          db,
          license_key,
          clientIp,
        );
        if (updatedRateLimit.blocked) {
          res.setHeader(
            "Retry-After",
            String(updatedRateLimit.retryAfterSeconds),
          );
          res.status(429).json({
            error: "Too many incorrect PIN attempts. Try again later.",
          });
          return;
        }
        res.status(403).json({ error: "Incorrect PIN. Reset rejected." });
        return;
      }

      const finalRateLimitCheck = await getUserControlPinRateLimit(
        db,
        license_key,
        clientIp,
      );
      if (finalRateLimitCheck.blocked) {
        res.setHeader(
          "Retry-After",
          String(finalRateLimitCheck.retryAfterSeconds),
        );
        res
          .status(429)
          .json({ error: "Too many incorrect PIN attempts. Try again later." });
        return;
      }
      await clearUserControlPinAttempts(db, license_key, clientIp);
      // Reset all device bindings to logged_out
      const now = Date.now();
      await db.execute({
        sql: "UPDATE devices SET status = 'logged_out', last_ping_at = ? WHERE license_id = ? AND status = 'active'",
        args: [now, license.id],
      });

      // Record audit log
      await db.execute({
        sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
            VALUES (?, ?, NULL, 'SELF_SERVICE_RESET', ?, 'reset', 200, 'User forced reset of all bound devices via PIN', ?)`,
        args: [
          "log_" + crypto.randomBytes(6).toString("hex"),
          license.key,
          (req.ip || "127.0.0.1") as string,
          now,
        ],
      });

      res.json({
        success: true,
        message:
          "All devices logged out and reset successfully. You can now login on another device.",
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// -------------------------------------------------------------
// PUBLIC CLIENT LICENSE VERIFICATION ENGINE (SERVERLESS)
// -------------------------------------------------------------

apiRouter.get("/v1/public-key", async (req: Request, res: Response) => {
  try {
    const db = getDbClient();
    const configResult = await db.execute(
      "SELECT ed25519_public_key FROM admin_config LIMIT 1",
    );

    if (configResult.rows.length === 0) {
      res.status(503).json({ error: "Server keypair not initialized" });
      return;
    }

    const publicKeyPem = configResult.rows[0].ed25519_public_key as string;

    const isRsa = publicKeyPem.includes("RSA") || publicKeyPem.length > 300;

    res.json({
      algorithm: isRsa ? "RSA-2048" : "Ed25519",
      publicKeyPem,
      serverTime: Date.now(),
    });
  } catch (error: any) {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

/**
 * Validate and auto-bind device with Multi-App Scoping & Cryptographic Ed25519 Signature
 */
apiRouter.post("/v1/license/validate", async (req: Request, res: Response) => {
  const ip =
    req.headers["x-forwarded-for"]?.toString().split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "127.0.0.1";
  const now = Date.now();

  try {
    const invalidValidationRequest = () =>
      res.status(400).json({
        valid: false,
        code: "INVALID_REQUEST",
        message: "Invalid validation request",
      });
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      invalidValidationRequest();
      return;
    }

    const {
      license_key,
      hwid: rawHwid,
      device_name = "Unknown",
      os_info = "Unknown",
      app_name, // can be app_slug (e.g. "dark_tool_pro") or app_id
      app_version,
      client_version,
      client_time,
    } = req.body;

    const optionalStringFields = [
      app_name,
      device_name,
      os_info,
      app_version,
      client_version,
    ];
    if (
      typeof license_key !== "string" ||
      !license_key.trim() ||
      typeof rawHwid !== "string" ||
      !rawHwid.trim() ||
      optionalStringFields.some(
        (value) => value !== undefined && typeof value !== "string",
      )
    ) {
      invalidValidationRequest();
      return;
    }
    const hwid = rawHwid.trim();
    if (!hwid) {
      invalidValidationRequest();
      return;
    }
    const requestNonce = req.body?.nonce;
    if (requestNonce !== undefined && (typeof requestNonce !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(requestNonce))) {
      invalidValidationRequest();
      return;
    }

    const db = getDbClient();

    // 1. Fetch server keys for signing
    const configResult = await db.execute(
      "SELECT ed25519_private_key, ed25519_public_key FROM admin_config LIMIT 1",
    );
    if (configResult.rows.length === 0) {
      res.status(503).json({ error: "License server uninitialized" });
      return;
    }
    const privateKeyPem = configResult.rows[0].ed25519_private_key as string;
    const publicKeyPem = configResult.rows[0].ed25519_public_key as string;

    // 2. Multi-App Scope Check if app_name is provided
    let matchedApp: any = null;
    if (app_name && typeof app_name === "string" && app_name.trim()) {
      const sanitizedSlug = app_name.trim().toLowerCase();
      const appResult = await db.execute({
        sql: "SELECT * FROM apps WHERE app_slug = ? OR id = ? LIMIT 1",
        args: [sanitizedSlug, app_name.trim()],
      });

      if (appResult.rows.length === 0) {
        await db.execute({
          sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                VALUES (?, ?, ?, ?, ?, 'reject', 403, 'Application not registered on server', ?)`,
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            license_key,
            sanitizedSlug,
            hwid,
            ip,
            now,
          ],
        });
        res.status(403).json({
          valid: false,
          code: "APP_NOT_FOUND",
          message: `Application "${app_name}" is not registered on license server`,
        });
        return;
      }

      matchedApp = appResult.rows[0];

      // Check if App is active
      if (matchedApp.status !== "active") {
        await db.execute({
          sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                VALUES (?, ?, ?, ?, ?, 'reject', 403, 'Application is inactive', ?)`,
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            license_key,
            matchedApp.app_slug,
            hwid,
            ip,
            now,
          ],
        });
        res.status(403).json({
          valid: false,
          code: "APP_INACTIVE",
          message: `Application "${matchedApp.display_name}" is currently disabled`,
        });
        return;
      }

      // Check min_version
      const appVersion = app_version || client_version;
      if (matchedApp.min_version && !appVersion) {
        res.status(400).json({
          valid: false,
          code: "APP_VERSION_REQUIRED",
          message: "Application version is required",
        });
        return;
      }
      if (matchedApp.min_version && appVersion) {
        // Simple semver compare helper: returns true if v1 < v2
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
          await db.execute({
            sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                  VALUES (?, ?, ?, ?, ?, 'reject', 426, 'Application version outdated (${appVersion} < ${matchedApp.min_version})', ?)`,
            args: [
              "log_" + crypto.randomBytes(6).toString("hex"),
              license_key,
              matchedApp.app_slug,
              hwid,
              ip,
              now,
            ],
          });
          res.status(426).json({
            valid: false,
            code: "APP_VERSION_OUTDATED",
            message: `Update required. Client version: ${appVersion}, Minimum required: ${matchedApp.min_version}`,
            current_version: appVersion,
            min_version: matchedApp.min_version,
          });
          return;
        }
      }
    }

    // 3. Fetch license record
    const licResult = await db.execute({
      sql: "SELECT * FROM licenses WHERE key = ? LIMIT 1",
      args: [license_key.trim().toUpperCase()],
    });

    if (licResult.rows.length === 0) {
      await db.execute({
        sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
              VALUES (?, ?, ?, ?, ?, 'validate', 404, 'License key not found', ?)`,
        args: [
          "log_" + crypto.randomBytes(6).toString("hex"),
          license_key,
          matchedApp?.app_slug || null,
          hwid,
          ip,
          now,
        ],
      });
      res.status(404).json({
        valid: false,
        code: "KEY_NOT_FOUND",
        message: "License key not found",
      });
      return;
    }

    const license = licResult.rows[0];

    // 4. App Isolation / Scope check
    if (license.app_id) {
      if (!matchedApp || matchedApp.id !== license.app_id) {
        await db.execute({
          sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
                VALUES (?, ?, ?, ?, ?, 'reject', 403, 'License key is not authorized for this app', ?)`,
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            license_key,
            matchedApp?.app_slug || null,
            hwid,
            ip,
            now,
          ],
        });
        res.status(403).json({
          valid: false,
          code: "LICENSE_APP_MISMATCH",
          message: "This license key is restricted to a different application",
        });
        return;
      }
    }

    // 5. Status check
    if (license.status === "revoked") {
      await db.execute({
        sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
              VALUES (?, ?, ?, ?, ?, 'reject', 403, 'License revoked by administrator', ?)`,
        args: [
          "log_" + crypto.randomBytes(6).toString("hex"),
          license_key,
          matchedApp?.app_slug || null,
          hwid,
          ip,
          now,
        ],
      });
      res.status(403).json({
        valid: false,
        code: "LICENSE_REVOKED",
        message: "License revoked by administrator",
      });
      return;
    }

    if (license.status === "suspended") {
      await db.execute({
        sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
              VALUES (?, ?, ?, ?, ?, 'reject', 403, 'License temporarily suspended', ?)`,
        args: [
          "log_" + crypto.randomBytes(6).toString("hex"),
          license_key,
          matchedApp?.app_slug || null,
          hwid,
          ip,
          now,
        ],
      });
      res.status(403).json({
        valid: false,
        code: "LICENSE_SUSPENDED",
        message: "License temporarily suspended",
      });
      return;
    }

    // 6. Expiry / First Activation Check
    if (license.status !== "active") {
      const status = String(license.status ?? "unknown");
      res.status(403).json({
        valid: false,
        code:
          status === "expired"
            ? "LICENSE_EXPIRED"
            : `LICENSE_${status.toUpperCase()}`,
        message:
          status === "expired"
            ? "License has expired"
            : `License is currently ${status}`,
      });
      return;
    }

    let activatedAt = license.activated_at as number | null;
    let expiresAt = license.expires_at as number | null;

    if (!activatedAt) {
      activatedAt = now;
      if (
        license.validity_type === "hourly" &&
        (license.validity_value as number) > 0
      ) {
        expiresAt = now + (license.validity_value as number) * 3600 * 1000;
      } else if (
        license.validity_type === "daily" &&
        (license.validity_value as number) > 0
      ) {
        expiresAt = now + (license.validity_value as number) * 86400 * 1000;
      }
    }

    if (expiresAt && now > expiresAt) {
      await db.execute({
        sql: `UPDATE licenses SET status = 'expired' WHERE id = ?`,
        args: [license.id as string],
      });
      await db.execute({
        sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
              VALUES (?, ?, ?, ?, ?, 'reject', 403, 'License expired', ?)`,
        args: [
          "log_" + crypto.randomBytes(6).toString("hex"),
          license_key,
          matchedApp?.app_slug || null,
          hwid,
          ip,
          now,
        ],
      });
      res.status(403).json({
        valid: false,
        code: "LICENSE_EXPIRED",
        message: "License expired",
      });
      return;
    }

    const deviceLimit = Number(license.device_limit);
    const deviceLeaseSeconds = await getDeviceLeaseSeconds(db, license.app_id);
    let finalizedResponse: Record<string, unknown> | undefined;
    let finalizedIncident: string | undefined;
    let pendingProof: { token: string; deviceId: string } | undefined;
    const binding = await bindDeviceWithinLimit({
      db,
      licenseId: license.id as string,
      hwid,
      deviceId: "dev_" + crypto.randomBytes(6).toString("hex"),
      deviceName: device_name,
      osInfo: os_info,
      ipAddress: ip,
      now,
      deviceLimit,
      deviceLeaseSeconds,
      rejectBlocked: true,
      activateLicense: true,
      finalizeBound: async (bound, tx) => {
        const effectiveActivatedAt = bound.activation?.activatedAt ?? activatedAt;
        const effectiveExpiresAt = bound.activation?.expiresAt ?? expiresAt;
        const signedData: Record<string, unknown> = {
          valid: true,
          license_key: license.key,
          status: "active",
          tier: license.tier || "Standard",
          app_slug: matchedApp ? matchedApp.app_slug : "global",
          app_name: matchedApp ? matchedApp.display_name : "Global",
          app_id: license.app_id || null,
          hwid,
          device_name,
          device_limit: deviceLimit,
          bound_devices_count: bound.boundDevicesCount,
          activated_at: effectiveActivatedAt,
          expires_at: effectiveExpiresAt,
          server_time: now,
          grace_period_hours: 72,
        };
        if (requestNonce !== undefined) {
          signedData.nonce = requestNonce;
          signedData.request_app = typeof app_name === "string" ? app_name.trim() : "";
        }
        const diagnostic = requestNonce !== undefined && matchedApp
          ? issueSdkDiagnosticCapability() : null;
        if (diagnostic) {
          signedData.diagnostic_token = diagnostic.token;
          signedData.diagnostic_incident_id = diagnostic.incident_id;
        }
        if (requestNonce !== undefined && req.body.stats_capability_version === 1) {
          const device = await tx.execute({
            sql: "SELECT id FROM devices WHERE license_id = ? AND hwid = ? AND status = 'active' LIMIT 1",
            args: [license.id as string, hwid],
          });
          if (!device.rows[0]?.id) throw new Error("Stats device binding unavailable");
          signedData.stats_capability = await issueDeviceStatsSession(tx, String(device.rows[0].id), now);
        }
        if (requestNonce !== undefined && req.body.logout_proof_version === 2) {
          const found = await tx.execute({
            sql: "SELECT id FROM devices WHERE license_id = ? AND hwid = ? LIMIT 1",
            args: [license.id as string, hwid],
          });
          if (!found.rows[0]?.id) throw new Error("Bound device unavailable");
          const token = prepareDeviceLogoutProof();
          signedData.device_logout_proof = token;
          pendingProof = { token, deviceId: String(found.rows[0].id) };
        }
        const signature = signPayload(canonicalJson(signedData), privateKeyPem);
        await tx.execute({
          sql: "INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at) "
             + "VALUES (?, ?, ?, ?, ?, 'validate', 200, 'Validated and signed successfully', ?)",
          args: [
            "log_" + crypto.randomBytes(6).toString("hex"),
            license_key, matchedApp?.app_slug || null, hwid, ip, now,
          ],
        });
        finalizedResponse = { ...signedData, signature, public_key: publicKeyPem };
        finalizedIncident = diagnostic?.incident_id;
      },
    });

    if (binding.status === "blocked") {
      res.status(403).json({
        valid: false,
        code: "DEVICE_BLOCKED",
        message: "This machine is blocked",
      });
      return;
    }

    if (binding.status === "limit") {
      const message = binding.existingDevice
        ? `Device limit reached (${binding.activeDevicesCount}/${deviceLimit})`
        : `Device limit exceeded (${binding.activeDevicesCount}/${deviceLimit})`;
      await db.execute({
        sql: `INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at)
              VALUES (?, ?, ?, ?, ?, 'reject', 403, ?, ?)`,
        args: [
          "log_" + crypto.randomBytes(6).toString("hex"),
          license_key,
          matchedApp?.app_slug || null,
          hwid,
          ip,
          message,
          now,
        ],
      });
      res.status(403).json({
        valid: false,
        code: "DEVICE_LIMIT_REACHED",
        message: binding.existingDevice
          ? `Device limit reached (${binding.activeDevicesCount}/${deviceLimit}). License is currently active on another device.`
          : `Device limit reached. Max allowed devices: ${deviceLimit}`,
        activeDevicesCount: binding.activeDevicesCount,
        deviceLimit,
      });
      return;
    }

    if (!finalizedResponse) throw new Error("Signed validation finalization missing");
    invalidateDeviceLogoutProof(String(license.id), hwid);
    if (pendingProof) {
      activateDeviceLogoutProof(
        pendingProof.token, pendingProof.deviceId, String(license.id), hwid,
      );
    }
    res.json(finalizedResponse);
    if (finalizedIncident) recordInternalDiagnostic(
      "server_api", "validate", "VALIDATION_OK", finalizedIncident,
    );
  } catch (error: any) {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

// SDK-STAT-01: isolated reporting capability, not license authorization.
apiRouter.post("/v1/device/stats", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const authorization = req.headers.authorization;
  const token = typeof authorization === "string" && authorization.startsWith("Bearer ")
    ? authorization.slice(7) : null;
  if (!allowDeviceStatsIp(req.socket.remoteAddress || "unknown")) {
    res.status(429).json({ code: "STATS_RATE_LIMITED" }); return;
  }
  if (Number(req.headers["content-length"] || 0) > 4608) {
    res.status(413).json({ code: "STATS_TOO_LARGE" }); return;
  }
  try {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).length !== 1 || !Object.hasOwn(body, "stats")) {
      res.status(400).json({ code: "INVALID_STATS" }); return;
    }
    await acceptDeviceStats(getDbClient(), token, body.stats);
    res.status(202).json({ code: "STATS_ACCEPTED" });
  } catch (error) {
    if (error instanceof DeviceStatsError) res.status(error.status).json({ code: error.code });
    else res.status(503).json({ code: "STATS_UNAVAILABLE" });
  }
});

// Ping Heartbeat
apiRouter.post("/v1/license/ping", async (req: Request, res: Response) => {
  try {
    const { license_key, hwid, nonce } = req.body;
    if (!license_key || !hwid) {
      res.status(400).json({ error: "license_key and hwid required" });
      return;
    }

    const db = getDbClient();
    const now = Date.now();

    // Terminal denials require server-signed, request-bound evidence. Older
    // clients retain the HTTP status/code, but unsigned replies carry no
    // cryptographic authority for newer SDKs.
    const sendTerminalDenial = async (
      httpStatus: 403 | 404,
      code: string,
      legacy: Record<string, unknown> = {},
    ): Promise<void> => {
      const response = { valid: false, code, ...legacy };
      const appName = req.body.app_name;
      if (typeof license_key !== "string" || typeof hwid !== "string"
          || typeof appName !== "string" || typeof nonce !== "string"
          || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
        res.status(httpStatus).json(response);
        return;
      }
      const binding = crypto.createHash("sha256").update(canonicalJson({
        license_key: license_key.trim().toUpperCase(),
        hwid,
        app_name: appName,
      }), "utf8").digest("hex");
      const proof = {
        valid: false, code, nonce, request_binding: binding, server_time: now,
      };
      try {
        const signing = await db.execute(
          "SELECT ed25519_private_key FROM admin_config LIMIT 1",
        );
        const privateKey = signing.rows[0]?.ed25519_private_key;
        if (typeof privateKey === "string" && privateKey.length > 0) {
          const signature = signPayload(canonicalJson(proof), privateKey);
          res.status(httpStatus).json({ ...response, ...proof, signature });
          return;
        }
      } catch {
        // No verifiable signing key: deny the operation but never fake a proof.
      }
      res.status(httpStatus).json(response);
    };

    const licRes = await db.execute({
      sql: "SELECT id, status, expires_at, app_id, device_limit FROM licenses WHERE key = ? LIMIT 1",
      args: [license_key.trim().toUpperCase()],
    });

    if (licRes.rows.length === 0) {
      await sendTerminalDenial(404, "NOT_FOUND", { message: "License not found" });
      return;
    }

    const license = licRes.rows[0];
    if (license.status !== "active") {
      await sendTerminalDenial(403, "LICENSE_INACTIVE", {
        status: license.status, message: `License is ${license.status}`,
      });
      return;
    }

    if (license.expires_at && now > (license.expires_at as number)) {
      await sendTerminalDenial(403, "LICENSE_EXPIRED", {
        status: "expired", message: "License has expired",
      });
      return;
    }

    if (license.app_id) {
      const appState = await db.execute({ sql: "SELECT status FROM apps WHERE id = ? LIMIT 1", args: [license.app_id] });
      if (!appState.rows.length || appState.rows[0].status !== "active") {
        await sendTerminalDenial(
          403, !appState.rows.length ? "APP_NOT_FOUND" : "APP_INACTIVE",
        );
        return;
      }
    }
    // Bind an explicitly named scoped heartbeat before any lease/capability mutation.
    const requestApp = req.body.app_name;
    if (requestApp !== undefined && (typeof requestApp !== "string" || !requestApp.trim())) {
      res.status(400).json({ error: "Invalid app_name" });
      return;
    }
    const requestedId = typeof requestApp === "string" ? requestApp.trim() : "";
    const requestedSlug = requestedId.toLowerCase();
    const enforceScope = requestedId !== "" && Boolean(license.app_id);
    if (enforceScope) {
      const matched = await db.execute({
        sql: "SELECT id FROM apps WHERE app_slug = ? OR id = ? LIMIT 1",
        args: [requestedSlug, requestedId],
      });
      if (!matched.rows.length || String(matched.rows[0].id) !== String(license.app_id)) {
        await sendTerminalDenial(403, "DEVICE_UNBOUND");
        return;
      }
    }
    // A stale but still-active binding may recover after a transient outage.
    // Explicitly logged-out, blocked or deleted bindings may never recover here.
    // Check if device is still bound and active on this license
    const devCheck = await db.execute({
      sql: "SELECT id, status, last_ping_at FROM devices WHERE license_id = ? AND hwid = ? LIMIT 1",
      args: [license.id as string, hwid],
    });

    if (devCheck.rows.length === 0 || devCheck.rows[0].status !== "active") {
      await sendTerminalDenial(403, "DEVICE_UNBOUND", {
        message: "Device binding was logged out or unlinked by administrator",
      });
      return;
    }

    const configResult = await db.execute(
      "SELECT ed25519_private_key FROM admin_config LIMIT 1",
    );
    if (configResult.rows.length === 0) {
      res.status(503).json({ error: SAFE_SERVER_ERROR });
      return;
    }

    // Serialize with other license binding changes. Never reactivate a row:
    // both the transaction and the conditional UPDATE require status='active'.
    const leaseSeconds = await getDeviceLeaseSeconds(db, license.app_id);
    let renewalTx: Awaited<ReturnType<typeof db.transaction>> | undefined;
    let renewedDeviceId: string | undefined;
    let refreshedStatsToken: string | undefined;
    try {
      renewalTx = await db.transaction("write");
      await renewalTx.lockLicense?.(license.id as string);
      // Stale devices retain their identity but cannot displace a new
      // lease holder or exceed the finite fresh-slot limit.
      const staleBefore = now - leaseSeconds * 1000;
      if (Number(devCheck.rows[0].last_ping_at) <= staleBefore &&
          Number(license.device_limit) !== -1) {
        const slots = await renewalTx.execute({
          sql: "SELECT COUNT(*) AS active_count FROM devices WHERE license_id = ? AND status = 'active' AND last_ping_at > ?",
          args: [license.id as string, staleBefore],
        });
        if (Number(slots.rows[0]?.active_count || 0) >= Number(license.device_limit)) {
          await renewalTx.rollback();
          res.status(409).json({ valid: false, code: "DEVICE_LEASE_SLOT_BUSY" });
          return;
        }
      }
      const renewed = await renewalTx.execute({
        sql: `UPDATE devices SET last_ping_at = CASE WHEN last_ping_at >= ? THEN last_ping_at + 1 ELSE ? END
              WHERE license_id = ? AND hwid = ? AND status = 'active'
                AND EXISTS (
                  SELECT 1 FROM licenses l
                  WHERE l.id = ? AND l.status = 'active'
                    AND (l.expires_at IS NULL OR l.expires_at > ?)
                  AND COALESCE(l.app_id, '') = ?
                    AND (l.app_id IS NULL OR EXISTS (
                      SELECT 1 FROM apps a WHERE a.id = l.app_id AND a.status = 'active'
                        AND (? = 0 OR a.app_slug = ? OR a.id = ?)
                    ))
                ) RETURNING id`,
        args: [now, now, license.id as string, hwid, license.id as string, now, String(license.app_id ?? ""), enforceScope ? 1 : 0, requestedSlug, requestedId],
      });
      // libSQL can report rowsAffected=0 for UPDATE ... RETURNING even
      // when a row was updated. The returned row identity is authoritative.
      // Require exactly the SAME previously verified active binding; never
      // reactivate a logged-out, blocked or replaced device.
      if (renewed.rows.length !== 1 ||
          String(renewed.rows[0].id) !== String(devCheck.rows[0].id)) {
        await renewalTx.rollback();
        await sendTerminalDenial(403, "DEVICE_UNBOUND", {
          message: "Device binding or license is no longer active",
        });
        return;
      }
      renewedDeviceId = String(renewed.rows[0].id);
      if (req.body.stats_capability_version === 1 && typeof nonce === "string" &&
          /^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
        refreshedStatsToken = await refreshDeviceStatsSession(renewalTx, renewedDeviceId, req.body.stats_capability, now);
      }
      await renewalTx.commit();
    } catch (error) {
      await renewalTx?.rollback();
      throw error;
    } finally {
      renewalTx?.close();
    }

    const signedData: Record<string, unknown> = {
      valid: true,
      status: "active",
      server_time: now,
      nonce: typeof nonce === "string" ? nonce : "",
    };
    if (refreshedStatsToken) signedData.stats_capability = refreshedStatsToken;
    // A validated v2 SDK refreshes its RAM-only logout capability on
    // signed heartbeat, avoiding forced logout after the one-hour proof TTL.
    const refreshedProof = req.body.logout_proof_version === 2
      && typeof nonce === "string" && nonce.length > 0 && renewedDeviceId
      ? prepareDeviceLogoutProof() : undefined;
    if (refreshedProof) signedData.device_logout_proof = refreshedProof;
    const signature = signPayload(
      canonicalJson(signedData),
      configResult.rows[0].ed25519_private_key as string,
    );
    if (refreshedProof && renewedDeviceId) {
      activateDeviceLogoutProof(refreshedProof, renewedDeviceId, String(license.id), hwid);
    }

    res.json({ ...signedData, signature });
  } catch (error: any) {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

// Optional v2 logout: single-use bearer issued only in a signed v2 validation.
 // Legacy v1 endpoints remain compatible until client migration is approved.
apiRouter.post("/v2/license/logout", async (req: Request, res: Response) => {
  const authorization = req.headers.authorization;
  const token = typeof authorization === "string" && authorization.startsWith("Bearer ")
    ? authorization.slice(7) : null;
  const claim = takeDeviceLogoutProof(token);
  if (!claim || typeof token !== "string") {
    res.status(403).json({ code: "INVALID_LOGOUT_PROOF" });
    return;
  }

  const db = getDbClient();
  let tx: Awaited<ReturnType<typeof db.transaction>> | undefined;
  let committed = false;
  try {
    tx = await db.transaction("write");
    await tx.lockLicense?.(claim.licenseId);
    const found = await tx.execute({
      sql: "SELECT l.key, d.status FROM devices d JOIN licenses l ON l.id = d.license_id "
         + "WHERE d.id = ? AND d.license_id = ? AND d.hwid = ? LIMIT 1",
      args: [claim.deviceId, claim.licenseId, claim.hwid],
    });
    if (!found.rows.length || found.rows[0].status !== "active") {
      await tx.rollback();
      res.status(403).json({ code: "DEVICE_UNBOUND" });
      return;
    }
    const now = Date.now();
    await tx.execute({
      sql: "UPDATE devices SET status = 'logged_out', last_ping_at = ? "
         + "WHERE id = ? AND license_id = ? AND hwid = ? AND status = 'active'",
      args: [now, claim.deviceId, claim.licenseId, claim.hwid],
    });
    await tx.execute({
      sql: "INSERT INTO validation_logs (id, license_key, app_slug, hwid, ip_address, action, status_code, message, created_at) "
         + "VALUES (?, ?, NULL, ?, NULL, 'logout', 200, 'Authenticated device logout completed', ?)",
      args: ["log_" + crypto.randomBytes(6).toString("hex"), String(found.rows[0].key), claim.hwid, now],
    });
    await tx.commit();
    committed = true;
    closeRealtimeDeviceSessions(claim.deviceId);
    res.json({ success: true });
  } catch {
    if (tx && !committed) {
      try { await tx.rollback(); } catch { /* preserve original failure */ }
    }
    restoreDeviceLogoutProof(token, claim);
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  } finally {
    tx?.close();
  }
});

// Logout / Deactivate device from client (Instant unbind to free device limit slot)
// Legacy clients must migrate to signed v2 device logout. Neither v1 route
// may mutate a binding based only on a license key and a disclosed HWID.
const handleLogoutOrDeactivate = (_req: Request, res: Response) => {
  res.status(403).json({ code: "LOGOUT_PROOF_REQUIRED" });
};

apiRouter.post("/v1/license/logout", handleLogoutOrDeactivate);
apiRouter.post("/v1/license/deactivate", handleLogoutOrDeactivate);

// -------------------------------------------------------------
// SDK DOWNLOAD ENDPOINTS
// -------------------------------------------------------------

apiRouter.get("/sdk/download/python", (_req: Request, res: Response) => {
  // Stable endpoint, one primary pip-installable source package.
  const filename = "licenx-python-sdk.zip";
  const archivePath = [
    path.resolve(process.cwd(), "dist", filename),
    path.resolve(process.cwd(), "public", filename),
  ].find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  if (!archivePath) {
    res.status(503).json({ error: "Python SDK package unavailable" });
    return;
  }
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="' + filename + '"');
  res.sendFile(archivePath, error => {
    if (error && !res.headersSent)
      res.status(500).json({ error: SAFE_SERVER_ERROR });
  });
});

// -------------------------------------------------------------
// STATS & AUDIT LOGS
// -------------------------------------------------------------

apiRouter.get(
  "/stats",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();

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

      res.json({
        totalApps: Number(sRow.total_apps || 0),
        totalLicenses: Number(sRow.total_licenses || 0),
        activeLicenses: Number(sRow.active_licenses || 0),
        expiredLicenses: Number(sRow.expired_licenses || 0),
        revokedLicenses: Number(sRow.revoked_licenses || 0),
        suspendedLicenses: Number(sRow.suspended_licenses || 0),
        activeDevices: Number(sRow.active_devices || 0),
        validations24h: Number(sRow.validations_24h || 0),
        serverTime: Date.now(),
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.get(
  "/logs",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      const { limit = "100", offset = "0", action } = req.query;
      // Bounded historical pagination; never modify retention or delete records.
      const parsedLimit = Number(limit);
      const parsedOffset = Number(offset);
      const pageLimit = Number.isSafeInteger(parsedLimit)
        ? Math.min(100, Math.max(1, parsedLimit)) : 100;
      const pageOffset = Number.isSafeInteger(parsedOffset) && parsedOffset >= 0
        ? parsedOffset : 0;

      let predicate = " WHERE 1=1";
      const filterArgs: any[] = [];
      if (action && typeof action === "string" && action !== "all") {
        predicate += " AND action = ?";
        filterArgs.push(action);
      }
      const [result, countResult] = await Promise.all([
        db.execute({
          sql: "SELECT * FROM validation_logs" + predicate +
            " ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
          args: [...filterArgs, pageLimit, pageOffset],
        }),
        db.execute({
          sql: "SELECT COUNT(*) AS total FROM validation_logs" + predicate,
          args: filterArgs,
        }),
      ]);
      res.json({
        logs: result.rows,
        total: Number(countResult.rows[0]?.total || 0),
        limit: pageLimit,
        offset: pageOffset,
        serverTime: Date.now(),
        serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    } catch {
      const incidentId = crypto.randomUUID();
      recordInternalDiagnostic("server_api", "request", "SERVER_API_FAILURE", incidentId);
      res.status(500).json({ error: SAFE_SERVER_ERROR, requestId: incidentId });
    }
  },
);

apiRouter.delete(
  "/logs",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      await db.execute("DELETE FROM validation_logs");
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// -------------------------------------------------------------
// SETTINGS & STORAGE (CLOUDFLARE R2 & CRYPTO)
// -------------------------------------------------------------

apiRouter.get(
  "/settings",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      const configResult = await db.execute(
        "SELECT username, ed25519_public_key, r2_config_json, created_at FROM admin_config LIMIT 1",
      );

      if (configResult.rows.length === 0) {
        res.status(404).json({ error: "Config not found" });
        return;
      }

      const row = configResult.rows[0];
      let r2Config: Partial<R2Config> = {};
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
        } catch {
          // ignore
        }
      }

      res.json({
        username: row.username,
        publicKeyPem: row.ed25519_public_key,
        r2Config,
        ...storageStatus(row.r2_config_json),
        hasTursoEnv: !isTursoPlaceholder(
          process.env.TURSO_DATABASE_URL,
          process.env.TURSO_AUTH_TOKEN,
        ),
        tursoUrl: !isTursoPlaceholder(
          process.env.TURSO_DATABASE_URL,
          process.env.TURSO_AUTH_TOKEN,
        )
          ? process.env.TURSO_DATABASE_URL || "file:vcon_data.db"
          : "file:vcon_data.db",
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.post(
  "/settings/r2",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { accountId, accessKeyId, secretAccessKey, bucketName, publicUrl, privateBucketName } =
        req.body;
      const db = getDbClient();

      let finalSecretKey = (secretAccessKey || "").trim();
      if (
        !finalSecretKey ||
        finalSecretKey === "••••••••••••••••" ||
        finalSecretKey.includes("•")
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
              finalSecretKey = parsed.secretAccessKey.trim();
            }
          } catch {
            // ignore
          }
        }
      }

      if (!finalSecretKey || finalSecretKey.includes("•")) {
        res.status(400).json({
          error:
            "Please enter your actual Cloudflare R2 Secret Access Key (not the masked placeholder).",
        });
        return;
      }

      const newR2Config: R2Config = {
        accountId: (accountId || "").trim(),
        accessKeyId: (accessKeyId || "").trim(),
        secretAccessKey: (finalSecretKey || "").trim(),
        bucketName: (bucketName || "").trim(),
        publicUrl: (publicUrl || "").trim(),
      };

      if (privateBucketName !== undefined && typeof privateBucketName !== "string") {
        res.status(400).json({ error: "Invalid private bucket name" }); return;
      }
      if (privateBucketName === undefined) {
        const existingConfig = await db.execute("SELECT r2_config_json FROM admin_config LIMIT 1");
        const stored = existingConfig.rows[0]?.r2_config_json;
        newR2Config.privateBucketName = stored ? JSON.parse(String(stored)).privateBucketName || "" : "";
      } else newR2Config.privateBucketName = privateBucketName.trim();
      if (newR2Config.privateBucketName && newR2Config.privateBucketName === newR2Config.bucketName) {
        res.status(400).json({ error: "Use a separate private backup bucket" }); return;
      }

      await db.execute({
        sql: "UPDATE admin_config SET r2_config_json = ?, updated_at = ?",
        args: [JSON.stringify(newR2Config), Date.now()],
      });

      res.json({ success: true, message: "R2 configuration saved" });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.post(
  "/settings/r2/test",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { accountId, accessKeyId, secretAccessKey, bucketName } = req.body;
      const db = getDbClient();

      let finalSecretKey = (secretAccessKey || "").trim();
      if (
        !finalSecretKey ||
        finalSecretKey === "••••••••••••••••" ||
        finalSecretKey.includes("•")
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
              finalSecretKey = parsed.secretAccessKey.trim();
            }
          } catch {
            // ignore
          }
        }
      }

      const config: R2Config = {
        accountId: (accountId || "").trim(),
        accessKeyId: (accessKeyId || "").trim(),
        secretAccessKey: (finalSecretKey || "").trim(),
        bucketName: (bucketName || "").trim(),
      };

      const testResult = await testR2Connection(config);
      res.json(testResult);
    } catch (error: any) {
      res.status(500).json({ success: false, message: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.get(
  "/r2/backups",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      const result = await db.execute(
        "SELECT * FROM r2_backups ORDER BY created_at DESC LIMIT 50",
      );
      res.set(privateBackupHeaders);
      res.json({ backups: result.rows.map(backupRecord) });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

apiRouter.post(
  "/settings/crypto/rotate",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const keypair = generateRSAKeyPair(2048);
      const db = getDbClient();

      await db.execute({
        sql: "UPDATE admin_config SET ed25519_private_key = ?, ed25519_public_key = ?, updated_at = ?",
        args: [keypair.privateKeyPem, keypair.publicKeyPem, Date.now()],
      });

      res.json({
        success: true,
        publicKeyPem: keypair.publicKeyPem,
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// -------------------------------------------------------------
// SITE SETTINGS & BRANDING CONTROL
// -------------------------------------------------------------

const DEFAULT_SITE_SETTINGS = {
  siteName: "LicenX",
  siteTagline: "Enterprise Software Licensing & Hardware Authorization Engine",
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

// Public endpoint for site settings (Accessible by user landing page, no auth needed)
apiRouter.get("/public/site-settings", async (req: Request, res: Response) => {
  try {
    const db = getDbClient();
    const configRes = await db.execute(
      "SELECT site_settings_json FROM admin_config LIMIT 1",
    );
    let siteSettings = { ...DEFAULT_SITE_SETTINGS };

    if (configRes.rows.length > 0 && configRes.rows[0].site_settings_json) {
      try {
        const parsed = JSON.parse(
          configRes.rows[0].site_settings_json as string,
        );
        siteSettings = { ...siteSettings, ...parsed };
      } catch {
        // ignore parse error
      }
    }

    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.json(publicSiteSettingsProjection(siteSettings));
  } catch (error: any) {
    res.status(500).json({ error: SAFE_SERVER_ERROR });
  }
});

// PN-01: public GET exposes enabled link/card fields only, never drafts or site settings.
apiRouter.get("/public/site-catalog", async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.json(await readPublishedPublicCatalog(getDbClient()));
  } catch {
    res.status(503).json({ code: "CATALOG_UNAVAILABLE" });
  }
});

// Admin endpoint to get full site settings + R2 configuration status
apiRouter.get(
  "/settings/site",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      const configRes = await db.execute(
        "SELECT site_settings_json, r2_config_json FROM admin_config LIMIT 1",
      );
      let siteSettings = { ...DEFAULT_SITE_SETTINGS };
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

      res.json({ siteSettings: publicSiteSettingsProjection(siteSettings), r2Configured, ...storageStatus(configRes.rows[0]?.r2_config_json) });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Admin endpoint to update site settings
apiRouter.post(
  "/settings/site",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const updatedSettings = await saveExistingSiteSettings(getDbClient(), req.body, DEFAULT_SITE_SETTINGS);
      res.json({ success: true, siteSettings: publicSiteSettingsProjection(updatedSettings) });
    } catch (error: unknown) {
      if (error instanceof PublicCatalogError) {
        res.status(error.status).json({ code: error.code });
      } else {
        res.status(500).json({ error: SAFE_SERVER_ERROR });
      }
    }
  },
);

// PN-01: Admin view includes disabled entries; PUT is versioned and protected by existing CSRF.
apiRouter.get("/admin/public-catalog", requireAdminAuth, async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.json(await readAdminPublicCatalog(getDbClient()));
  } catch {
    res.status(503).json({ code: "CATALOG_UNAVAILABLE" });
  }
});

apiRouter.put("/admin/public-catalog", requireAdminAuth, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.json(await updateAdminPublicCatalog(getDbClient(), req.body));
  } catch (error: unknown) {
    if (error instanceof PublicCatalogError) {
      res.status(error.status).json({ code: error.code });
    } else {
      res.status(503).json({ code: "CATALOG_UNAVAILABLE" });
    }
  }
});

// Admin branding upload through the configured storage provider.
apiRouter.post("/settings/upload", requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const asset = prepareAssetUpload(req.body);
    const storage = await loadStorage(getDbClient());
    const result = await storage.putPublic(asset.key, asset.data, asset.contentType);
    res.json({ success: true, ...result });
  } catch (error) {
    const failure = storageError(error);
    res.status(failure.status).json({ error: failure.message, code: failure.code });
  }
});

apiRouter.get("/storage/backups/:id", requireAdminAuth, async (req: Request, res: Response) => {
  res.set(privateBackupHeaders);
  try {
    const db = getDbClient();
    const file = await readBackup(db, await loadStorage(db), String(req.params.id));
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    res.send(Buffer.from(file.data));
  } catch (error) {
    const failure = storageError(error);
    res.status(failure.status).json({ error: failure.message, code: failure.code });
  }
});

// Public Asset / S3 Storage Proxy (Permanent Non-Expiring Serving)
apiRouter.get(
  ["/public/assets/*", "/storage/file/*"],
  async (req: Request, res: Response) => {
    try {
      const fullPath = req.path;
      let assetKey = fullPath.replace(
        /^\/(public\/assets|storage\/file)\//,
        "",
      );
      try {
        assetKey = decodeURIComponent(assetKey);
      } catch {
        // ignore
      }

      assertPublicAssetKey(assetKey);

      const db = getDbClient();
      const storage = await loadStorage(db);
      const fileRes = await storage.readPublic(assetKey);

      res.setHeader(
        "Content-Type",
        fileRes.contentType || "application/octet-stream",
      );
      res.set(publicAssetHeaders);
      res.send(Buffer.from(fileRes.data));
    } catch (error: any) {
      const failure = storageError(error);
      res.status(failure.status).json({ error: failure.message, code: failure.code });
    }
  },
);

// -------------------------------------------------------------
// EXTERNAL STORE REST API ENDPOINTS (/api/v1/admin/*)
// -------------------------------------------------------------

// Middleware: Authenticate Admin API Key with granular scope verification.
// Bounded per-process IP limiter; Express req.ip honours configured trusted proxies.
const adminApiRateLimits = createAdminApiRateLimiter();

export function requireAdminApiKey(requiredScope?: string) {
  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      // 1. Rate limit by Express-normalized client IP, not raw X-Forwarded-For.
      const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
      if (!adminApiRateLimits.check(clientIp)) {
        res.setHeader("Retry-After", "60");
        res.status(429).json({
          success: false,
          error:
            "Too Many Requests: Rate limit exceeded (max 120 requests/minute). Please slow down.",
        });
        return;
      }
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        res.status(401).json({
          success: false,
          error:
            "Unauthorized: Missing or malformed Bearer token in Authorization header",
        });
        return;
      }

      const secret = authHeader.substring(7).trim();
      if (!secret || !secret.startsWith("vcon_sec_")) {
        res.status(401).json({
          success: false,
          error: "Unauthorized: Invalid Admin API secret key format",
        });
        return;
      }

      const secretHash = hashAdminApiSecret(secret);
      const db = getDbClient();
      const result = await db.execute({
        sql: "SELECT id, name, key_prefix, secret_hash, permissions_json, app_id, status FROM admin_api_keys WHERE secret_hash = ? LIMIT 1",
        args: [secretHash],
      });

      if (result.rows.length === 0) {
        res.status(401).json({
          success: false,
          error: "Unauthorized: Invalid Admin API secret key",
        });
        return;
      }

      const apiKey = result.rows[0];
      if (apiKey.status !== "active") {
        res.status(403).json({
          success: false,
          error: "Forbidden: Admin API key is " + apiKey.status,
        });
        return;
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
          res.status(403).json({
            success: false,
            error: "Forbidden: API key lacks required scope " + requiredScope,
          });
          return;
        }
      }

      // Update last_used_at timestamp asynchronously
      db.execute({
        sql: "UPDATE admin_api_keys SET last_used_at = ? WHERE id = ?",
        args: [Date.now(), apiKey.id],
      }).catch((err) => {
        console.error("[Admin API Key] Failed to update last_used_at:", err);
      });

      (req as any).adminApiKey = {
        id: apiKey.id,
        name: apiKey.name,
        key_prefix: apiKey.key_prefix,
        app_id: apiKey.app_id || null,
      };

      next();
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: SAFE_SERVER_ERROR,
      });
    }
  };
}

// 1. Create License (for external store checkout / webhook integration)
apiRouter.post(
  "/v1/admin/licenses",
  requireAdminApiKey("licenses:create"),
  async (req: Request, res: Response) => {
    try {
      const validationError = validateAdminLicenseCreation(req.body);
      if (validationError) {
        res.status(400).json({ success: false, error: validationError });
        return;
      }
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
      } = req.body;

      const db = getDbClient();
      const apiKeyScopeAppId = (req as any).adminApiKey?.app_id || null;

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
          res.status(400).json({
            success: false,
            error: `Invalid app specified: '${requestedAppIdentifier}' does not match any registered application`,
          });
          return;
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
        res.status(403).json({
          success: false,
          error: `Forbidden: This API key is restricted to application ID '${apiKeyScopeAppId}' and cannot issue licenses for another application`,
        });
        return;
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

      res.status(201).json({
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
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: SAFE_SERVER_ERROR,
      });
    }
  },
);

// 2. Get License Details & PIN
apiRouter.get(
  "/v1/admin/licenses/:key",
  requireAdminApiKey("licenses:read"),
  async (req: Request, res: Response) => {
    try {
      const { key } = req.params;
      if (!key) {
        res.status(400).json({ success: false, error: "Missing license key" });
        return;
      }

      const cleanKey = key.trim().toUpperCase();
      const db = getDbClient();
      const licRes = await db.execute({
        sql: "SELECT id, key, status, tier, app_id, device_limit, validity_type, validity_value, activated_at, expires_at, created_at, customer_name, customer_email, notes, pin FROM licenses WHERE key = ? LIMIT 1",
        args: [cleanKey],
      });

      if (licRes.rows.length === 0) {
        res.status(404).json({ success: false, error: "License not found" });
        return;
      }

      const lic = licRes.rows[0];
      const scopedApp = (req as any).adminApiKey?.app_id;
      if (scopedApp && lic.app_id !== scopedApp) {
        res.status(403).json({ success: false, error: "Forbidden: application scope mismatch" });
        return;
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

      res.json({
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
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: SAFE_SERVER_ERROR,
      });
    }
  },
);

// 3. Reset License Devices (Unbind Slots)
apiRouter.post(
  "/v1/admin/licenses/:key/reset",
  requireAdminApiKey("licenses:manage"),
  async (req: Request, res: Response) => {
    try {
      const { key } = req.params;
      if (!key) {
        res.status(400).json({ success: false, error: "Missing license key" });
        return;
      }

      const cleanKey = key.trim().toUpperCase();
      const db = getDbClient();
      const licRes = await db.execute({
        sql: "SELECT id, app_id FROM licenses WHERE key = ? LIMIT 1",
        args: [cleanKey],
      });

      if (licRes.rows.length === 0) {
        res.status(404).json({ success: false, error: "License not found" });
        return;
      }

      const scopedApp = (req as any).adminApiKey?.app_id;
      if (scopedApp && licRes.rows[0].app_id !== scopedApp) {
        res.status(403).json({ success: false, error: "Forbidden: application scope mismatch" });
        return;
      }
      const licId = licRes.rows[0].id as string;
      const deleteRes = await db.execute({
        sql: "DELETE FROM devices WHERE license_id = ?",
        args: [licId],
      });

      res.json({
        success: true,
        message:
          "All devices unbound successfully. License is fresh and ready for new hardware.",
        reset_devices_count: deleteRes.rowsAffected ?? 0,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: SAFE_SERVER_ERROR,
      });
    }
  },
);

// 4. Update License Status (Suspend / Revoke / Activate)
apiRouter.patch(
  "/v1/admin/licenses/:key/status",
  requireAdminApiKey("licenses:manage"),
  async (req: Request, res: Response) => {
    try {
      const { key } = req.params;
      const { status } = req.body;

      if (!key) {
        res.status(400).json({ success: false, error: "Missing license key" });
        return;
      }

      const validStatuses = ["active", "suspended", "revoked", "expired"];
      if (!status || !validStatuses.includes(status)) {
        res.status(400).json({
          success: false,
          error: "Invalid status. Must be one of: " + validStatuses.join(", "),
        });
        return;
      }

      const cleanKey = key.trim().toUpperCase();
      const db = getDbClient();
      const licRes = await db.execute({
        sql: "SELECT id, status, app_id FROM licenses WHERE key = ? LIMIT 1",
        args: [cleanKey],
      });

      if (licRes.rows.length === 0) {
        res.status(404).json({ success: false, error: "License not found" });
        return;
      }

      const scopedApp = (req as any).adminApiKey?.app_id;
      if (scopedApp && licRes.rows[0].app_id !== scopedApp) {
        res.status(403).json({ success: false, error: "Forbidden: application scope mismatch" });
        return;
      }
      const licId = licRes.rows[0].id as string;
      await db.execute({
        sql: "UPDATE licenses SET status = ? WHERE id = ?",
        args: [status, licId],
      });

      res.json({
        success: true,
        message: "License status updated to " + status,
        license_key: cleanKey,
        status,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: SAFE_SERVER_ERROR,
      });
    }
  },
);

// Restricted Public API controls — existing admin session/CSRF protection.
const publicApiControlFailure = (res: Response, error: unknown) => {
  const status = error instanceof PublicApiControlError ? error.status : 500;
  const message = error instanceof PublicApiControlError ? error.message : SAFE_SERVER_ERROR;
  res.status(status).json({ success: false, error: message });
};

apiRouter.get("/public-license-api-control", requireAdminAuth, async (_req: Request, res: Response) => {
  try { res.json({ success: true, ...await getPublicApiControl(getDbClient()), environment_enabled: process.env.PUBLIC_LICENSE_CHECK_ENABLED !== 'false' }); }
  catch (error) { publicApiControlFailure(res, error); }
});

apiRouter.put("/public-license-api-control", requireAdminAuth, async (req: Request, res: Response) => {
  try { res.json(await setPublicApiEnabled(getDbClient(), req.body?.enabled)); }
  catch (error) { publicApiControlFailure(res, error); }
});

apiRouter.post("/public-license-api-control/domains", requireAdminAuth, async (req: Request, res: Response) => {
  try { res.status(201).json(await createPublicApiDomain(getDbClient(), req.body || {})); }
  catch (error) { publicApiControlFailure(res, error); }
});

apiRouter.patch("/public-license-api-control/domains/:id", requireAdminAuth, async (req: Request, res: Response) => {
  try { res.json(await updatePublicApiDomain(getDbClient(), req.params.id, req.body?.enabled)); }
  catch (error) { publicApiControlFailure(res, error); }
});

apiRouter.delete("/public-license-api-control/domains/:id", requireAdminAuth, async (req: Request, res: Response) => {
  try { res.json(await revokePublicApiDomain(getDbClient(), req.params.id)); }
  catch (error) { publicApiControlFailure(res, error); }
});

// -------------------------------------------------------------
// ADMIN PANEL API KEY MANAGEMENT ENDPOINTS (Session Authenticated)
// -------------------------------------------------------------

// List all API keys
apiRouter.get(
  "/admin-api-keys",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const db = getDbClient();
      const result = await db.execute(
        "SELECT id, name, key_prefix, permissions_json, app_id, last_used_at, status, created_at FROM admin_api_keys ORDER BY created_at DESC",
      );
      res.json({
        success: true,
        keys: result.rows,
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Create new API key
apiRouter.post(
  "/admin-api-keys",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const {
        name,
        prefix = "live",
        permissions = ["licenses:create", "licenses:read", "licenses:manage"],
        app_id = null,
      } = req.body;

      if (!name || typeof name !== "string" || !name.trim()) {
        res.status(400).json({ error: "Key name is required" });
        return;
      }

      const generated = generateAdminApiKey(prefix);
      const db = getDbClient();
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

      res.status(201).json({
        success: true,
        key: {
          id: generated.id,
          name: name.trim(),
          key_prefix: generated.keyPrefix,
          secret: generated.secret, // Only returned ONCE upon creation!
          permissions: JSON.parse(permsJson),
          app_id: app_id ? String(app_id).trim() : null,
          status: "active",
          created_at: now,
        },
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);

// Revoke/Delete API key
apiRouter.delete(
  "/admin-api-keys/:id",
  requireAdminAuth,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const db = getDbClient();
      await db.execute({
        sql: "DELETE FROM admin_api_keys WHERE id = ?",
        args: [id],
      });
      res.json({
        success: true,
        message: "Admin API key deleted successfully",
      });
    } catch (error: any) {
      res.status(500).json({ error: SAFE_SERVER_ERROR });
    }
  },
);
