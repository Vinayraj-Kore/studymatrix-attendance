import mysql from "mysql2/promise";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const envPath = resolve(process.cwd(), ".env");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf-8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const idx = t.indexOf("=");
    if (idx === -1) continue;
    const key = t.slice(0, idx).trim();
    const val = t.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
}

async function main() {
  const conn = await mysql.createConnection(process.env.DATABASE_URL! + "?ssl-mode=REQUIRED");
  console.log("Connected!\n");

  // Find the admin user
  const [adminRows] = await conn.execute(
    `SELECT u.id FROM users u
     JOIN local_credentials lc ON lc.userId = u.id
     WHERE lc.identifier = 'ADMIN@ICRE'`
  ) as any[];

  const adminUserId = (adminRows as any[])[0]?.id;
  if (!adminUserId) { console.error("Admin user not found!"); process.exit(1); }
  console.log(`Admin userId = ${adminUserId}`);

  // Check if faculty profile already exists
  const [existing] = await conn.execute(
    `SELECT id FROM faculty_profiles WHERE userId = ?`, [adminUserId]
  ) as any[];

  if ((existing as any[]).length > 0) {
    console.log("Faculty profile already exists. Updating to superadmin...");
    await conn.execute(
      `UPDATE faculty_profiles SET accessRole = 'superadmin', active = 1 WHERE userId = ?`,
      [adminUserId]
    );
  } else {
    console.log("Inserting faculty profile for admin...");
    await conn.execute(
      `INSERT INTO faculty_profiles (userId, fullName, accessRole, active) VALUES (?, 'ICRE Administrator', 'superadmin', 1)`,
      [adminUserId]
    );
  }

  console.log("✅ Faculty profile ensured for ADMIN@ICRE (superadmin)");

  // Verify
  const [faculty] = await conn.execute("SELECT * FROM faculty_profiles");
  console.log("\nFaculty profiles now:"); console.table(faculty);

  await conn.end();
  console.log("\nDone! Please log out and log back in on the app.");
}

main().catch(e => { console.error(e); process.exit(1); });
