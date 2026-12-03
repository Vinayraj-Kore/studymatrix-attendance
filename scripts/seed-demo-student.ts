/**
 * seed-demo-student.ts
 * Inserts a demo student and queries listStudentsByClass to verify visibility.
 * Run with:  npx tsx scripts/seed-demo-student.ts
 */
import crypto from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import mysql from "mysql2/promise";

// ── Load .env manually ──────────────────────────────────────────────────────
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

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL not found in .env");

const conn = await mysql.createConnection(DATABASE_URL + "?ssl-mode=REQUIRED");

console.log("\n🔗 Connected to database.\n");

// ── Check existing students ──────────────────────────────────────────────────
console.log("📋 Existing students in student_profiles:");
const [existingStudents] = await conn.execute(
  `SELECT sp.user_id, sp.full_name, sp.enrollment_number, sp.class_division, sp.roll_number, u.open_id
   FROM student_profiles sp
   JOIN users u ON u.id = sp.user_id
   LIMIT 20`
);
console.table(existingStudents);

// ── Insert demo student ──────────────────────────────────────────────────────
const enrollmentNumber = "DEMO2024001";
const openId = `local-student-${crypto.createHash("sha256").update(enrollmentNumber).digest("hex").slice(0, 32)}`;

// Check if already exists
const [existing] = await conn.execute(
  `SELECT id FROM student_profiles WHERE enrollment_number = ?`,
  [enrollmentNumber]
) as any[];

if ((existing as any[]).length > 0) {
  console.log("⚠️  Demo student already exists, skipping insert.\n");
} else {
  console.log("\n➕ Inserting demo student...");
  const [userResult] = await conn.execute(
    `INSERT INTO users (open_id, name, login_method, role, last_signed_in)
     VALUES (?, 'Demo Student', 'local-password', 'user', NOW())`,
    [openId]
  ) as any[];

  const userId = (userResult as any).insertId;
  await conn.execute(
    `INSERT INTO student_profiles (user_id, full_name, enrollment_number, roll_number, mobile_number, parent_mobile_number, class_division, device_tag, device_verified)
     VALUES (?, 'Demo Student', ?, '1', '9999999999', '8888888888', 'TY', 'SM-DEMO2024001', 0)`,
    [userId, enrollmentNumber]
  );
  console.log(`✅ Demo student inserted! userId=${userId}\n`);
}

// ── Test the listStudentsByClass query (All) ─────────────────────────────────
console.log("🔍 Testing listStudentsByClass query (no filter = All):");
const [allStudents] = await conn.execute(
  `SELECT sp.user_id, sp.full_name, sp.enrollment_number, sp.class_division
   FROM student_profiles sp`
);
console.table(allStudents);

console.log(`\n📊 Total students in DB: ${(allStudents as any[]).length}`);

// ── Test with TY filter ──────────────────────────────────────────────────────
console.log("\n🔍 Testing listStudentsByClass query (filter = 'TY%'):");
const [tyStudents] = await conn.execute(
  `SELECT sp.user_id, sp.full_name, sp.enrollment_number, sp.class_division
   FROM student_profiles sp
   WHERE sp.class_division LIKE 'TY%'`
);
console.table(tyStudents);

await conn.end();
console.log("\n✅ Done!\n");
