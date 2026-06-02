/**
 * Example: authenticate and fetch the current profile.
 *
 * Google sign-in requires a real Google ID token obtained on a device/browser.
 * The backup-email OTP flow is easier to drive from a script:
 *
 *   1) await client.auth.backupEmailLoginStart("you@example.com")
 *   2) check your inbox for the code
 *   3) const user = await client.auth.backupEmailLoginVerify("you@example.com", "123456")
 */
import { SetlogClient } from "../src/index.js";

async function main() {
  const client = new SetlogClient();

  const email = process.env.SETLOG_EMAIL;
  const code = process.env.SETLOG_CODE;

  if (email && !code) {
    await client.auth.backupEmailLoginStart(email);
    console.log(`Login code sent to ${email}. Re-run with SETLOG_CODE=...`);
    return;
  }

  if (email && code) {
    const user = await client.auth.backupEmailLoginVerify(email, code);
    console.log("Logged in as", user.name, user.userId);
    const me = await client.user.getProfile();
    console.log("Profile:", JSON.stringify(me, null, 2));
    return;
  }

  console.log("Set SETLOG_EMAIL (and then SETLOG_CODE) to try the OTP flow.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
