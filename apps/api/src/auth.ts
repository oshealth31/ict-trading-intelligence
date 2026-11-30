import { verify } from "@node-rs/argon2";
import { SignJWT, jwtVerify } from "jose";

export const SESSION_COOKIE = "ict_session";
export const SESSION_HOURS = 12;

export interface AuthConfig {
  adminEmail: string;
  /** Argon2id encoded hash ($argon2id$...). Generate with `pnpm --filter @ict/api hash-password`. */
  adminPasswordHash: string;
  /** At least 32 characters; shared with the web app to check sessions. */
  sessionSecret: string;
}

export function authConfigFromEnv(env: NodeJS.ProcessEnv): AuthConfig | null {
  const adminEmail = env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPasswordHash = env.ADMIN_PASSWORD_HASH?.trim();
  const sessionSecret = env.SESSION_SECRET?.trim();
  if (!adminEmail || !adminPasswordHash || !sessionSecret) return null;
  if (sessionSecret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  if (!adminPasswordHash.startsWith("$argon2id$")) throw new Error("ADMIN_PASSWORD_HASH must be an Argon2id hash");
  return { adminEmail, adminPasswordHash, sessionSecret };
}

const key = (secret: string) => new TextEncoder().encode(secret);

/** `storedHash` (a password changed in the app) takes precedence over the configured hash. */
export async function checkCredentials(cfg: AuthConfig, email: string, password: string, storedHash?: string | null): Promise<boolean> {
  // Always run the hash check so timing does not reveal whether the email matched.
  let ok = false;
  try {
    ok = await verify(storedHash || cfg.adminPasswordHash, password);
  } catch {
    ok = false;
  }
  return ok && email.trim().toLowerCase() === cfg.adminEmail;
}

export async function issueSession(cfg: AuthConfig, email: string, sessionVersion = 1): Promise<string> {
  return new SignJWT({ role: "admin", sv: sessionVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(email)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_HOURS}h`)
    .sign(key(cfg.sessionSecret));
}

export async function readSession(cfg: AuthConfig, token: string | undefined): Promise<{ email: string; role: string; sv: number } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(cfg.sessionSecret), { algorithms: ["HS256"] });
    return { email: String(payload.sub), role: String(payload.role), sv: typeof payload.sv === "number" ? payload.sv : 1 };
  } catch {
    return null;
  }
}

/** Simple fixed-window limiter for login attempts, per client key. */
export class LoginLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly max = 5,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns false when the key is over its limit. */
  allow(k: string): boolean {
    const t = this.now();
    const e = this.hits.get(k);
    if (!e || e.resetAt <= t) {
      this.hits.set(k, { count: 1, resetAt: t + this.windowMs });
      return true;
    }
    e.count++;
    return e.count <= this.max;
  }

  reset(k: string) {
    this.hits.delete(k);
  }
}

/** Rules for a new password: long enough to resist guessing, not absurdly long. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 12) return "Use at least 12 characters.";
  if (pw.length > 512) return "Use at most 512 characters.";
  if (/^(.)\1+$/.test(pw)) return "Don't repeat a single character.";
  return null;
}
