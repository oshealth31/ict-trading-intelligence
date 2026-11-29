/**
 * Prints an Argon2id hash for ADMIN_PASSWORD_HASH.
 * Usage: pnpm --filter @ict/api hash-password -- "your password"
 */
import { hash } from "@node-rs/argon2";

const pw = process.argv.slice(2).filter((a) => a !== "--").join(" ");
if (pw.length < 12) {
  console.error("Use a password of at least 12 characters.");
  process.exit(1);
}
// Algorithm 2 = Argon2id. Parameters follow OWASP's minimum guidance.
console.log(await hash(pw, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 }));
