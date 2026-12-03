# StudyMatrix Attendance

> **Status: Active Development (v1.0)** — Currently under active development and continuous improvement for real-world classroom deployment, tighter UI polish, and multi-device reliability.

A full-stack **Android & Web Academic Attendance Management Platform** built for the **Computer Engineering Department at Institute of Civil and Rural Engineering (ICRE), Gargoti**. StudyMatrix combines **Android Bluetooth Classic proximity verification (`SM-<ENROLLMENT>`)** with **timed 6-digit fallback codes**, **faculty roster overrides**, **live attendance analytics**, and **one-tap PDF / CSV register exports** backed by Express, tRPC, Drizzle ORM, and MariaDB/MySQL.

---

## Key Features

- **Role-Based Workspaces**: Dedicated **Student** and **Faculty & Administration** portals using local enrollment/admin credentials with salted `scrypt` hashing and signed session tokens.
- **Bluetooth Classic Proximity Discovery (`SM-*`)**: Scans nearby Android devices whose Bluetooth adapter name matches `^SM-[A-Z0-9]+$`, resolving matched students live against the class roster in MariaDB (`trpc.attendance.matchBluetoothDevices`). Includes a single-device classroom simulation mode for development and UI testing.
- **Timed 6-Digit Fallback Code & Manual Override**: Opens a 10-minute session window with a server-hashed backup code (`trpc.attendance.markByCode`) and instant tap-to-toggle `Manual link` overrides for offline devices.
- **Faculty Command Desk & Catalog Management**: Live enrollment counts, department attendance snapshots, subject/timetable CRUD (`trpc.catalog.*`), and targeted class notices (`trpc.notices.*`).
- **Student Dashboard & Analytics**: Live attendance percentages, date/class/subject-filtered bar charts, `Test My Bluetooth` device-tag self-check, department notices inbox, and lecture reminders (`expo-notifications`).
- **Institutional PDF & CSV Reporting**: One-tap lecture and selected-range full-day absence registers generated on-device via `expo-print` and shared via `expo-sharing`.

---

## App Screenshots

### Faculty & Live Bluetooth Discovery Flow

<table>
  <tr>
    <td align="center"><b>1. Welcome &amp; Live DB Check</b></td>
    <td align="center"><b>2. Faculty Command Desk</b></td>
    <td align="center"><b>3. Live Bluetooth Scan</b></td>
    <td align="center"><b>4. Matched &amp; Manual Roster</b></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/01-welcome-backend-check.png" width="210" alt="Welcome & Backend Check" /></td>
    <td align="center"><img src="docs/screenshots/02-faculty-desk.png" width="210" alt="Faculty Desk" /></td>
    <td align="center"><img src="docs/screenshots/03-bluetooth-live-scan.png" width="210" alt="Live Bluetooth Discovery" /></td>
    <td align="center"><img src="docs/screenshots/04-bluetooth-matched-roster.png" width="210" alt="Matched & Manual Override Roster" /></td>
  </tr>
</table>

### Student Workspace & Attendance Reports

<table>
  <tr>
    <td align="center"><b>5. Bluetooth Tag Binding</b></td>
    <td align="center"><b>6. Student Self-Test &amp; Live Alert</b></td>
    <td align="center"><b>7. Interactive Attendance Log</b></td>
    <td align="center"><b>8. Records &amp; Audit Summary</b></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/05-student-bluetooth-setup.png" width="210" alt="Student Bluetooth Device Setup" /></td>
    <td align="center"><img src="docs/screenshots/06-student-home-selftest.png" width="210" alt="Student Dashboard & Bluetooth Test" /></td>
    <td align="center"><img src="docs/screenshots/07-student-attendance-log.png" width="210" alt="Student Attendance History" /></td>
    <td align="center"><img src="docs/screenshots/08-faculty-records-audit.png" width="210" alt="Faculty Attendance Records Audit" /></td>
  </tr>
</table>

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Mobile & Web UI** | React Native (`0.81`), Expo (`~54`), Expo Router (`~6`), TypeScript, NativeWind |
| **State & API Client** | `@trpc/react-query`, `@tanstack/react-query`, `superjson` |
| **Native Bluetooth** | `react-native-bluetooth-classic` (Android `BLUETOOTH_SCAN` / `BLUETOOTH_CONNECT`) |
| **Backend Server** | Node.js, Express, tRPC `v11`, `zod`, `jose` |
| **Database & ORM** | MariaDB / MySQL, Drizzle ORM (`drizzle-orm` + `mysql2`) |
| **Exports & Alerts** | `expo-print`, `expo-sharing`, `expo-notifications` |
| **Testing** | Vitest (`pnpm test`) |

---

## Architecture & Database Schema

The database schema (`drizzle/schema.ts`) uses 9 core relational tables:
- `users` & `localCredentials` — Account identities and salted `scrypt` login records
- `studentProfiles` & `facultyProfiles` — Enrollment numbers, roll numbers, divisions, `SM-*` device tags, and verification flags
- `subjects` & `timetableEntries` — Department subjects, rooms, faculty assignments, and lecture schedules
- `attendanceSessions` — Active/closed timed lecture sessions with SHA-hashed 6-digit fallback codes
- `attendanceRecords` — Per-student `present` / `absent` / `manual` statuses tagged by `bluetooth`, `code`, `wifi`, or `manual`
- `notices` — Class-targeted and department-wide announcements

---

## Project Structure

```text
studymatrix-attendance/
├── app/                     # Expo Router screens (Welcome, Student & Faculty workspaces)
│   └── (tabs)/index.tsx     # Primary mobile & web UI shell
├── components/              # Shared safe-area and UI primitives
├── server/                  # Express + tRPC API routers and MariaDB queries
│   ├── _core/               # Express bootstrap, auth SDK, cookies
│   ├── db.ts                # Drizzle query & mutation helpers
│   └── routers.ts           # tRPC procedures (auth, catalog, attendance, notices, exports)
├── drizzle/                 # Drizzle MySQL schema and migrations
├── lib/                     # Bluetooth Classic bridge, exports, notifications, tRPC client
├── shared/                  # Pure domain logic (code generation, tag rules, nearby-device checks)
├── docs/screenshots/        # App UI screenshots displayed in README
├── scripts/                 # Env loader, Gradle patcher, DB reset/seed helpers
├── tests/                   # Vitest unit tests for domain rules
├── schema.sql               # Reference SQL schema
└── package.json             # Workspace scripts and dependencies
```

---

## Quick Start (Local Development)

### 1. Prerequisites
- **Node.js** `20+` and **`pnpm`** (`9.12+`)
- **MySQL / MariaDB** running locally (e.g., port `3306`)
- **Android Device / Android Studio** (required for native `react-native-bluetooth-classic` testing via custom dev build; Expo Go does not include the native Bluetooth Classic bridge)

### 2. Install Dependencies
```bash
pnpm install
```

### 3. Configure Environment
Copy `.env.example` to `.env` and update your database URL and secret:
```bash
cp .env.example .env
```

### 4. Push Database Schema & Seed Demo Data
```bash
pnpm db:push
pnpm tsx scripts/seed-demo-student.ts
```

### 5. Run Backend & Metro Bundler
```bash
pnpm dev
```

For testing on a USB-connected Android handset:
```bash
adb reverse tcp:3000 tcp:3000
adb reverse tcp:8081 tcp:8081
pnpm android
```

---

## Available Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Starts Express/tRPC backend (`:3000`) and Metro bundler concurrently |
| `pnpm dev:server` | Starts only the backend server with `tsx watch` |
| `pnpm dev:metro` | Starts Expo Metro server on port `8081` |
| `pnpm test` | Runs Vitest unit tests (`tests/*.test.ts`) |
| `pnpm check` | Runs TypeScript type checking (`tsc --noEmit`) |
| `pnpm db:push` | Generates and applies Drizzle migrations to MariaDB/MySQL |
| `pnpm build` | Bundles backend server for production via `esbuild` |

---

## Active Roadmap

This project is actively being developed and refined. Current areas of ongoing work include:
- Multi-phone classroom Bluetooth discovery stress testing & signal filtering
- Expanded faculty analytics, date-range filters, and audit views
- Streamlined release APK signing and deployment automation via EAS

---

## Author

**Vinayraj Kore**  
Computer Engineering Student · Institute of Civil and Rural Engineering (ICRE), Gargoti  
Founder, StudyMatrix & Kore Travels Booking  
LinkedIn: [linkedin.com/in/vinayraj-kore-841918452](https://www.linkedin.com/in/vinayraj-kore-841918452/)  
GitHub: [github.com/Vinayraj-Kore/studymatrix-attendance](https://github.com/Vinayraj-Kore/studymatrix-attendance)
