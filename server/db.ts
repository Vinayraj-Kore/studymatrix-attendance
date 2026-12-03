import crypto from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import {
  attendanceRecords,
  attendanceSessions,
  facultyProfiles,
  InsertUser,
  localCredentials,
  notices,
  studentProfiles,
  subjects,
  users,
} from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

/** Performs a read-only query so the client can verify API and database reachability. */
export async function getBackendTestStatus() {
  const db = await getDb();
  if (!db) return { api: "online" as const, database: "unavailable" as const };
  try {
    const databaseConnected = await Promise.race([
      db.select({ id: users.id }).from(users).limit(1).then(() => true).catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3500)),
    ]);
    return { api: "online" as const, database: databaseConnected ? "connected" as const : "unavailable" as const };
  } catch (error) {
    console.warn("[Testing] Database health check failed:", error);
    return { api: "online" as const, database: "unavailable" as const };
  }
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = "admin";
      updateSet.role = "admin";
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db.insert(users).values(values).onDuplicateKeyUpdate({
      set: updateSet,
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}

export async function getFacultyProfile(userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(facultyProfiles).where(eq(facultyProfiles.userId, userId)).limit(1);
  return result[0];
}

export async function getStudentProfile(userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(studentProfiles).where(eq(studentProfiles.userId, userId)).limit(1);
  return result[0];
}

export async function upsertStudentProfile(input: {
  userId: number;
  fullName: string;
  enrollmentNumber: string;
  rollNumber: string;
  mobileNumber: string;
  classDivision: string;
  deviceTag: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.insert(studentProfiles).values(input).onDuplicateKeyUpdate({
    set: {
      fullName: input.fullName,
      enrollmentNumber: input.enrollmentNumber,
      rollNumber: input.rollNumber,
      mobileNumber: input.mobileNumber,
      classDivision: input.classDivision,
      deviceTag: input.deviceTag,
      updatedAt: new Date(),
    },
  });
}

export async function markDeviceVerified(userId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(studentProfiles).set({ deviceVerified: true, updatedAt: new Date() }).where(eq(studentProfiles.userId, userId));
}

export async function upsertFacultyProfile(input: {
  userId: number;
  fullName: string;
  accessRole: "admin" | "superadmin";
  active: boolean;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.insert(facultyProfiles).values(input).onDuplicateKeyUpdate({
    set: { fullName: input.fullName, accessRole: input.accessRole, active: input.active, updatedAt: new Date() },
  });
}

export async function setFacultyActive(userId: number, active: boolean) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(facultyProfiles).set({ active, updatedAt: new Date() }).where(eq(facultyProfiles.userId, userId));
}

export async function listFacultyProfiles() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(facultyProfiles).orderBy(desc(facultyProfiles.createdAt));
}

export async function createAttendanceSession(input: {
  subjectId: number;
  classDivision: string;
  adminId: number;
  sessionDate: string;
  attendanceCodeHash: string;
  codeExpiresAt: Date;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const result = await db.insert(attendanceSessions).values(input).$returningId();
  const sessionId = result[0]?.id;
  if (!sessionId) throw new Error("Attendance session ID was not returned");
  return sessionId;
}

export async function getAttendanceSession(sessionId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(attendanceSessions).where(eq(attendanceSessions.id, sessionId)).limit(1);
  return result[0];
}

export async function closeAttendanceSession(sessionId: number, adminId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(attendanceSessions).set({ status: "closed", closedAt: new Date() }).where(and(eq(attendanceSessions.id, sessionId), eq(attendanceSessions.adminId, adminId)));
}

export async function upsertAttendanceRecord(input: {
  sessionId: number;
  studentId: number;
  status: "present" | "absent" | "manual";
  method: "bluetooth" | "wifi" | "code" | "manual";
  markedByAdminId?: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.insert(attendanceRecords).values(input).onDuplicateKeyUpdate({
    set: {
      status: input.status,
      method: input.method,
      markedByAdminId: input.markedByAdminId ?? null,
      markedAt: new Date(),
    },
  });
}

export async function createNotice(input: { title: string; body: string; sentByAdminId: number; targetClass: string }) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const result = await db.insert(notices).values(input).$returningId();
  const noticeId = result[0]?.id;
  if (!noticeId) throw new Error("Notice ID was not returned");
  return noticeId;
}

export async function listNotices(classDivision?: string) {
  const db = await getDb();
  if (!db) return [];
  const all = await db
    .select({
      id: notices.id,
      title: notices.title,
      body: notices.body,
      sentByAdminId: notices.sentByAdminId,
      targetClass: notices.targetClass,
      createdAt: notices.createdAt,
      authorName: facultyProfiles.fullName,
    })
    .from(notices)
    .leftJoin(facultyProfiles, eq(notices.sentByAdminId, facultyProfiles.userId))
    .orderBy(desc(notices.createdAt));
  return classDivision ? all.filter((notice) => notice.targetClass === "all" || notice.targetClass === classDivision) : all;
}

export async function getActiveAttendanceSession(options: { classDivision?: string; adminId?: number }) {
  const db = await getDb();
  if (!db) return null;
  const filters = [eq(attendanceSessions.status, "active")];
  if (options.classDivision) filters.push(eq(attendanceSessions.classDivision, options.classDivision));
  if (options.adminId) filters.push(eq(attendanceSessions.adminId, options.adminId));
  const rows = await db
    .select({
      sessionId: attendanceSessions.id,
      subjectId: attendanceSessions.subjectId,
      subjectName: subjects.name,
      subjectCode: subjects.code,
      teacherName: subjects.teacherName,
      room: subjects.room,
      startTime: subjects.startTime,
      endTime: subjects.endTime,
      classDivision: attendanceSessions.classDivision,
      sessionDate: attendanceSessions.sessionDate,
      startedAt: attendanceSessions.startedAt,
      codeExpiresAt: attendanceSessions.codeExpiresAt,
    })
    .from(attendanceSessions)
    .innerJoin(subjects, eq(attendanceSessions.subjectId, subjects.id))
    .where(and(...filters))
    .orderBy(desc(attendanceSessions.startedAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function listStudentsByClass(classDivision?: string) {
  const db = await getDb();
  if (!db) return [];
  const query = db
    .select({
      studentId: studentProfiles.userId,
      fullName: studentProfiles.fullName,
      enrollmentNumber: studentProfiles.enrollmentNumber,
      rollNumber: studentProfiles.rollNumber,
      classDivision: studentProfiles.classDivision,
      deviceTag: studentProfiles.deviceTag,
      deviceVerified: studentProfiles.deviceVerified,
    })
    .from(studentProfiles);
  const rows = classDivision && classDivision.trim()
    ? await query.where(eq(studentProfiles.classDivision, classDivision.trim()))
    : await query;
  return rows.sort((a, b) => {
    const na = Number(a.rollNumber);
    const nb = Number(b.rollNumber);
    if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
    return a.rollNumber.localeCompare(b.rollNumber);
  });
}

export async function getLatestSessionReport(adminId: number) {
  const db = await getDb();
  if (!db) return null;
  const sessionRows = await db
    .select({
      sessionId: attendanceSessions.id,
      sessionDate: attendanceSessions.sessionDate,
      classDivision: attendanceSessions.classDivision,
      status: attendanceSessions.status,
      subjectName: subjects.name,
      subjectCode: subjects.code,
      teacherName: subjects.teacherName,
      room: subjects.room,
      startTime: subjects.startTime,
      endTime: subjects.endTime,
    })
    .from(attendanceSessions)
    .innerJoin(subjects, eq(attendanceSessions.subjectId, subjects.id))
    .where(eq(attendanceSessions.adminId, adminId))
    .orderBy(desc(attendanceSessions.startedAt), desc(attendanceSessions.id))
    .limit(1);
  const session = sessionRows[0];
  if (!session) return null;
  const records = await db
    .select({
      studentId: attendanceRecords.studentId,
      studentName: studentProfiles.fullName,
      enrollmentNumber: studentProfiles.enrollmentNumber,
      status: attendanceRecords.status,
      method: attendanceRecords.method,
      markedAt: attendanceRecords.markedAt,
    })
    .from(attendanceRecords)
    .innerJoin(studentProfiles, eq(attendanceRecords.studentId, studentProfiles.userId))
    .where(eq(attendanceRecords.sessionId, session.sessionId))
    .orderBy(asc(studentProfiles.rollNumber));
  return { session, records };
}

export async function getAdminDashboardStats(adminId: number) {
  const db = await getDb();
  if (!db) return null;
  const [adminSubjects, activeFaculty, allStudents, activeSessions, recentRecords] = await Promise.all([
    db.select().from(subjects).where(eq(subjects.assignedAdminId, adminId)).orderBy(asc(subjects.startTime)),
    db.select({ id: facultyProfiles.id }).from(facultyProfiles).where(eq(facultyProfiles.active, true)),
    db.select({ id: studentProfiles.id }).from(studentProfiles),
    db.select({ id: attendanceSessions.id }).from(attendanceSessions).where(and(eq(attendanceSessions.adminId, adminId), eq(attendanceSessions.status, "active"))),
    db.select({ status: attendanceRecords.status }).from(attendanceRecords),
  ]);
  const presentCount = recentRecords.filter((r) => r.status === "present" || r.status === "manual").length;
  const averagePercentage = recentRecords.length > 0 ? Math.round((presentCount / recentRecords.length) * 100) : 0;
  return {
    subjects: adminSubjects,
    activeSessionCount: activeSessions.length,
    activeFacultyCount: activeFaculty.length,
    totalStudents: allStudents.length,
    averagePercentage,
  };
}

export async function listRecordsForSession(sessionId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(attendanceRecords).where(eq(attendanceRecords.sessionId, sessionId));
}

export async function getSubject(subjectId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(subjects).where(eq(subjects.id, subjectId)).limit(1);
  return result[0];
}

export async function listAdminSubjects(adminId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(subjects).where(eq(subjects.assignedAdminId, adminId)).orderBy(asc(subjects.code));
}

export async function createAdminSubject(input: {
  name: string;
  code: string;
  classDivision: string;
  teacherName: string;
  room: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  assignedAdminId: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const result = await db.insert(subjects).values(input).$returningId();
  const subjectId = result[0]?.id;
  if (!subjectId) throw new Error("Subject ID was not returned");
  return subjectId;
}

export async function updateAdminSubject(input: {
  id: number;
  name: string;
  code: string;
  classDivision: string;
  teacherName: string;
  room: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  assignedAdminId: number;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  await db.update(subjects).set({
    name: input.name,
    code: input.code,
    classDivision: input.classDivision,
    teacherName: input.teacherName,
    room: input.room,
    dayOfWeek: input.dayOfWeek,
    startTime: input.startTime,
    endTime: input.endTime,
    updatedAt: new Date(),
  }).where(and(eq(subjects.id, input.id), eq(subjects.assignedAdminId, input.assignedAdminId)));
}

export async function deleteAdminSubject(subjectId: number, adminId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const linkedSessions = await db.select({ id: attendanceSessions.id }).from(attendanceSessions).where(eq(attendanceSessions.subjectId, subjectId)).limit(1);
  if (linkedSessions.length > 0) throw new Error("This subject has attendance sessions and cannot be deleted. Update it instead to preserve attendance history.");
  await db.delete(subjects).where(and(eq(subjects.id, subjectId), eq(subjects.assignedAdminId, adminId)));
}

export async function listStudentAttendanceHistory(studentId: number, startDate: string, endDate: string) {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    date: attendanceSessions.sessionDate,
    subject: subjects.name,
    code: subjects.code,
    classDivision: attendanceSessions.classDivision,
    status: attendanceRecords.status,
    method: attendanceRecords.method,
  }).from(attendanceRecords)
    .innerJoin(attendanceSessions, eq(attendanceRecords.sessionId, attendanceSessions.id))
    .innerJoin(subjects, eq(attendanceSessions.subjectId, subjects.id))
    .where(and(eq(attendanceRecords.studentId, studentId), gte(attendanceSessions.sessionDate, startDate), lte(attendanceSessions.sessionDate, endDate)))
    .orderBy(desc(attendanceSessions.sessionDate), desc(attendanceSessions.id));
}

export async function listDailyAbsences(adminId: number, startDate: string, endDate: string) {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    date: attendanceSessions.sessionDate,
    subject: subjects.name,
    teacherName: subjects.teacherName,
    classDivision: attendanceSessions.classDivision,
    room: subjects.room,
    startTime: subjects.startTime,
    endTime: subjects.endTime,
    studentName: studentProfiles.fullName,
    enrollmentNumber: studentProfiles.enrollmentNumber,
  }).from(attendanceRecords)
    .innerJoin(attendanceSessions, eq(attendanceRecords.sessionId, attendanceSessions.id))
    .innerJoin(subjects, eq(attendanceSessions.subjectId, subjects.id))
    .innerJoin(studentProfiles, eq(attendanceRecords.studentId, studentProfiles.userId))
    .where(and(eq(attendanceSessions.adminId, adminId), eq(attendanceRecords.status, "absent"), gte(attendanceSessions.sessionDate, startDate), lte(attendanceSessions.sessionDate, endDate)))
    .orderBy(desc(attendanceSessions.sessionDate));
}

export async function matchStudentsByDeviceTags(classDivision: string, deviceTags: string[]) {
  const db = await getDb();
  if (!db || deviceTags.length === 0) return [];
  const matches = await db.select({
    studentId: studentProfiles.userId,
    fullName: studentProfiles.fullName,
    enrollmentNumber: studentProfiles.enrollmentNumber,
    deviceTag: studentProfiles.deviceTag,
    deviceVerified: studentProfiles.deviceVerified,
  }).from(studentProfiles).where(and(eq(studentProfiles.classDivision, classDivision), inArray(studentProfiles.deviceTag, deviceTags)));
  if (matches.length > 0) await db.update(studentProfiles).set({ deviceVerified: true, updatedAt: new Date() }).where(inArray(studentProfiles.userId, matches.map((student) => student.studentId)));
  return matches.map((student) => ({ ...student, deviceVerified: true }));
}

function hashLocalPassword(password: string) {
  const salt = crypto.randomBytes(16).toString("hex");
  const digest = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${digest}`;
}

function verifyLocalPassword(password: string, storedHash: string) {
  const [salt, expected] = storedHash.split(":");
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

export async function registerLocalStudent(input: {
  fullName: string;
  enrollmentNumber: string;
  rollNumber: string;
  mobileNumber: string;
  classDivision: string;
  deviceTag: string;
  password: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const enrollmentNumber = input.enrollmentNumber.trim().toUpperCase();
  const existing = await db.select({ id: studentProfiles.id }).from(studentProfiles).where(eq(studentProfiles.enrollmentNumber, enrollmentNumber)).limit(1);
  if (existing.length > 0) throw new Error("This enrollment number is already registered. Please sign in instead.");
  const openId = `local-student-${crypto.createHash("sha256").update(enrollmentNumber).digest("hex").slice(0, 32)}`;
  const userResult = await db.insert(users).values({ openId, name: input.fullName.trim(), loginMethod: "local-password", role: "user", lastSignedIn: new Date() }).$returningId();
  const userId = userResult[0]?.id;
  if (!userId) throw new Error("Unable to create student account");
  await db.insert(studentProfiles).values({ userId, fullName: input.fullName.trim(), enrollmentNumber, rollNumber: input.rollNumber.trim(), mobileNumber: input.mobileNumber.trim(), classDivision: input.classDivision.trim(), deviceTag: input.deviceTag });
  await db.insert(localCredentials).values({ userId, identifier: enrollmentNumber, accountType: "student", passwordHash: hashLocalPassword(input.password) });
  return { userId, openId, fullName: input.fullName.trim(), enrollmentNumber, classDivision: input.classDivision.trim(), deviceTag: input.deviceTag };
}

async function seedStarterCatalogIfEmpty(adminUserId: number) {
  const db = await getDb();
  if (!db) return;
  const existingSubjects = await db.select({ id: subjects.id }).from(subjects).limit(1);
  if (existingSubjects.length > 0) return;
  await db.insert(subjects).values([
    {
      name: "Data Structures",
      code: "CS-301",
      classDivision: "TY Computer A",
      teacherName: "Prof. Meera Kulkarni",
      room: "Room 204",
      dayOfWeek: 1,
      startTime: "10:30",
      endTime: "11:30",
      assignedAdminId: adminUserId,
    },
    {
      name: "Database Systems",
      code: "CS-302",
      classDivision: "TY Computer B",
      teacherName: "Prof. Anil Deshmukh",
      room: "Room 102",
      dayOfWeek: 1,
      startTime: "13:30",
      endTime: "14:30",
      assignedAdminId: adminUserId,
    },
  ]);
}

async function ensureLocalAdministrator() {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const existing = await db.select().from(localCredentials).where(eq(localCredentials.identifier, "ADMIN")).limit(1);
  if (existing[0]) {
    await seedStarterCatalogIfEmpty(existing[0].userId);
    return existing[0];
  }
  const userResult = await db.insert(users).values({ openId: "local-admin", name: "StudyMatrix Administrator", loginMethod: "local-password", role: "admin", lastSignedIn: new Date() }).$returningId();
  const userId = userResult[0]?.id;
  if (!userId) throw new Error("Unable to create administrator account");
  await db.insert(facultyProfiles).values({ userId, fullName: "StudyMatrix Administrator", accessRole: "superadmin", active: true });
  await db.insert(localCredentials).values({ userId, identifier: "ADMIN", accountType: "admin", passwordHash: hashLocalPassword("admin@2026"), mustChangePassword: true });
  await seedStarterCatalogIfEmpty(userId);
  const created = await db.select().from(localCredentials).where(eq(localCredentials.identifier, "ADMIN")).limit(1);
  if (!created[0]) throw new Error("Unable to initialize administrator credentials");
  return created[0];
}

export async function loginWithLocalCredentials(identifier: string, password: string) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const normalizedIdentifier = identifier.trim().toUpperCase();
  const credential = normalizedIdentifier === "ADMIN" ? await ensureLocalAdministrator() : (await db.select().from(localCredentials).where(eq(localCredentials.identifier, normalizedIdentifier)).limit(1))[0];
  if (!credential || !verifyLocalPassword(password, credential.passwordHash)) throw new Error("Invalid enrollment number or password");
  const userRow = (await db.select().from(users).where(eq(users.id, credential.userId)).limit(1))[0];
  if (!userRow) throw new Error("Account record could not be loaded");
  if (credential.accountType === "student") {
    const student = await getStudentProfile(credential.userId);
    if (!student) throw new Error("Student profile could not be loaded");
    return { accountType: "student" as const, userId: credential.userId, openId: userRow.openId, fullName: student.fullName, classDivision: student.classDivision, deviceTag: student.deviceTag, deviceVerified: student.deviceVerified, mustChangePassword: false };
  }
  const faculty = await getFacultyProfile(credential.userId);
  return { accountType: "admin" as const, userId: credential.userId, openId: userRow.openId, fullName: faculty?.fullName ?? "StudyMatrix Administrator", classDivision: null, deviceTag: null, deviceVerified: false, mustChangePassword: credential.mustChangePassword };
}

export async function changeLocalAdminPassword(userId: number, currentPassword: string, nextPassword: string) {
  const db = await getDb();
  if (!db) throw new Error("Database is not available");
  const credential = (await db.select().from(localCredentials).where(and(eq(localCredentials.userId, userId), eq(localCredentials.accountType, "admin"))).limit(1))[0];
  if (!credential || !verifyLocalPassword(currentPassword, credential.passwordHash)) throw new Error("Current administrator password is incorrect");
  await db.update(localCredentials).set({ passwordHash: hashLocalPassword(nextPassword), mustChangePassword: false, updatedAt: new Date() }).where(eq(localCredentials.id, credential.id));
}
