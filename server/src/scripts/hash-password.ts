/** Usage: pnpm --filter server exec tsx src/scripts/hash-password.ts '<password>'  -> prints a scrypt$ hash for ADMIN_PASSWORD. */
import { hashPassword } from "../lib/crypto.js";

const pw = process.argv[2];
if (!pw) {
  console.error("Give the password as the first argument.");
  process.exit(1);
}
console.log(hashPassword(pw));
