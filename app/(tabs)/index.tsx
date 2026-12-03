import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import * as Auth from "@/lib/_core/auth";
import * as Haptics from "expo-haptics";
import * as Clipboard from "expo-clipboard";
import * as IntentLauncher from "expo-intent-launcher";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import {
  ActivityIndicator,
  Animated,
  Alert,
  Easing,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { ScreenContainer } from "@/components/screen-container";
import { deviceTag, studentName, studentRecords, studentSubjects } from "@/lib/attendance-types";
import { cancelStudyMatrixDiscovery, describeBluetoothDiscoveryError, scanStudyMatrixDevices, setStudyMatrixDeviceName } from "@/lib/bluetooth-classic";
import { shareAttendanceCsv, shareAttendancePdf, type AttendanceReport } from "@/lib/attendance-export";
import { shareDailyAttendancePdf, type DailyAttendanceReport } from "@/lib/daily-attendance-report";
import { buildUpcomingSession, scheduleAttendanceReminder } from "@/lib/attendance-notifications";
import { trpc } from "@/lib/trpc";

const collegeCrest = require("../../assets/images/college-logo.png");

type Screen =
  | "welcome"
  | "studentLogin"
  | "studentRegister"
  | "deviceSetup"
  | "adminLogin"
  | "changeAdminPassword"
  | "studentHome"
  | "studentRecords"
  | "code"
  | "notices"
  | "adminHome"
  | "startSession"
  | "liveSession"
  | "adminRecords"
  | "composeNotice"
  | "manageInfo"
  | "profile";
type Role = "student" | "admin";
type ScanState = "idle" | "discovering" | "complete" | "error";
type IconName = ComponentProps<typeof MaterialIcons>["name"];

const colors = {
  navy: "#0B1F3A",
  gold: "#C89B3C",
  maroon: "#6B1E2F",
  paper: "#F8F6F1",
  ink: "#172033",
  muted: "#667085",
  border: "#E6E0D7",
  green: "#237A57",
};

function feedback() {
  if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

function Button({ label, icon, onPress, tone = "navy" }: { label: string; icon?: IconName; onPress: () => void; tone?: "navy" | "gold" | "outline" | "maroon" }) {
  const palette = tone === "gold" ? [colors.gold, colors.navy] : tone === "outline" ? ["#FFFFFF", colors.navy] : tone === "maroon" ? [colors.maroon, "#FFFFFF"] : [colors.navy, "#FFFFFF"];
  return <Pressable onPress={() => { feedback(); onPress(); }} style={({ pressed }) => [styles.button, { backgroundColor: palette[0], borderColor: tone === "outline" ? colors.navy : palette[0], borderWidth: tone === "outline" ? 1.2 : 0 }, pressed && styles.pressed]}>
    {icon ? <MaterialIcons name={icon} size={19} color={palette[1]} /> : null}
    <Text style={[styles.buttonText, { color: palette[1] }]}>{label}</Text>
  </Pressable>;
}

function RoundIcon({ name, background = "#EAF0F8", color = colors.navy }: { name: IconName; background?: string; color?: string }) {
  return <View style={[styles.roundIcon, { backgroundColor: background }]}><MaterialIcons name={name} size={22} color={color} /></View>;
}

function AnimatedCollegeCrest({ size = 88 }: { size?: number }) {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 1050, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 1050, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    animation.start();
    return () => animation.stop();
  }, [pulse]);
  const scale = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1.025] });
  const translateY = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, -2] });
  return <Animated.View style={[styles.crestAnimation, { width: size, height: size, transform: [{ scale }, { translateY }] }]}><Image accessibilityLabel="Institute of Civil and Rural Engineering college crest" source={collegeCrest} style={styles.crestImage} resizeMode="contain" /></Animated.View>;
}

function BrandedLoader({ label, compact = false }: { label: string; compact?: boolean }) {
  return <View accessibilityRole="progressbar" style={[styles.brandedLoader, compact && styles.brandedLoaderCompact]}><AnimatedCollegeCrest size={compact ? 48 : 76} /><ActivityIndicator size="small" color={colors.gold} /><Text style={[styles.brandedLoaderText, compact && styles.brandedLoaderTextCompact]}>{label}</Text></View>;
}

function Title({ children, action, onAction }: { children: string; action?: string; onAction?: () => void }) {
  return <View style={styles.titleRow}><Text style={styles.sectionTitle}>{children}</Text>{action && onAction ? <Pressable onPress={onAction}><Text style={styles.titleAction}>{action}</Text></Pressable> : null}</View>;
}

function getTimeGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function summarizeSubjects(rows: Array<{ code: string; subject: string; status: string }>) {
  const map = rows.reduce<Record<string, { code: string; name: string; attended: number; total: number }>>((acc, row) => {
    const key = `${row.code}::${row.subject}`;
    const existing = acc[key] ?? { code: row.code, name: row.subject, attended: 0, total: 0 };
    existing.total += 1;
    if (row.status === "present" || row.status === "manual") existing.attended += 1;
    acc[key] = existing;
    return acc;
  }, {});
  const palette = [colors.gold, colors.maroon, colors.green, colors.navy];
  return Object.values(map).map((item, idx) => ({ ...item, color: palette[idx % palette.length] }));
}

type ActiveAdminSession = {
  sessionId: number;
  subjectId: number;
  subjectName: string;
  classDivision: string;
  code: string;
  codeExpiresAt: Date;
};

export default function HomeScreen() {
  const utils = trpc.useUtils();
  const [screen, setScreen] = useState<Screen>("welcome");
  const [role, setRole] = useState<Role>("student");
  const [code, setCode] = useState("");
  const [codeState, setCodeState] = useState<"idle" | "success" | "error">("idle");
  const [codeMessage, setCodeMessage] = useState<string | null>(null);
  const [scanState, setScanState] = useState<ScanState>("idle");
  const [detectedCount, setDetectedCount] = useState(0);
  const [scanError, setScanError] = useState<string | null>(null);
  const scanRunRef = useRef(0);
  const [noticeSent, setNoticeSent] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountName, setAccountName] = useState("");
  const [studentClassDivision, setStudentClassDivision] = useState("TY Computer A");
  const [studentDeviceTag, setStudentDeviceTag] = useState(deviceTag);
  const [deviceSetupComplete, setDeviceSetupComplete] = useState(false);
  const [deviceVerified, setDeviceVerified] = useState(false);
  const [bluetoothTestState, setBluetoothTestState] = useState<"idle" | "testing" | "success" | "error">("idle");
  const [bluetoothTestMessage, setBluetoothTestMessage] = useState<string | null>(null);
  const bluetoothToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const [discoveredTags, setDiscoveredTags] = useState<string[]>([]);
  const [manualLinks, setManualLinks] = useState<Array<{ studentId?: number; fullName: string; enrollmentNumber: string; deviceTag: string; manuallyLinked: true }>>([]);
  const [excludedStudentIds, setExcludedStudentIds] = useState<number[]>([]);
  const [localAdminPassword, setLocalAdminPassword] = useState("");
  const [localAdminUserId, setLocalAdminUserId] = useState<number | null>(null);
  const [activeAdminSession, setActiveAdminSession] = useState<ActiveAdminSession | null>(null);
  const [matchedStudents, setMatchedStudents] = useState<Array<{ studentId?: number; fullName: string; enrollmentNumber: string; deviceTag: string }>>([]);
  const bluetoothMatch = trpc.attendance.matchBluetoothDevices.useMutation();
  const markByCode = trpc.attendance.markByCode.useMutation();
  const submitSessionMutation = trpc.attendance.submitSession.useMutation();

  const open = (next: Screen) => {
    setCodeState("idle");
    setCodeMessage(null);
    if (next !== "composeNotice") setNoticeSent(false);
    setScreen(next);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  const exitToWelcome = () => {
    void Auth.removeSessionToken();
    setAccountName("");
    setLocalAdminPassword("");
    setLocalAdminUserId(null);
    setActiveAdminSession(null);
    setMatchedStudents([]);
    setManualLinks([]);
    setExcludedStudentIds([]);
    setDiscoveredTags([]);
    open("welcome");
  };

  if (screen === "welcome") return <Welcome onStudent={() => open("studentLogin")} onAdmin={() => open("adminLogin")} />;
  if (screen === "studentLogin") return <StudentAccess onBack={() => open("welcome")} onAuthenticated={(result) => { setRole("student"); setAccountName(result.fullName); setStudentClassDivision(result.classDivision || "TY Computer A"); setStudentDeviceTag(result.deviceTag ?? deviceTag); setDeviceVerified(result.deviceVerified); void utils.invalidate(); open("deviceSetup"); }} onRegister={() => open("studentRegister")} />;
  if (screen === "studentRegister") return <StudentRegistration onBack={() => open("studentLogin")} onRegistered={(result) => { setRole("student"); setAccountName(result.fullName); setStudentClassDivision(result.classDivision || "TY Computer A"); setStudentDeviceTag(result.deviceTag ?? deviceTag); setDeviceVerified(false); void utils.invalidate(); open("deviceSetup"); }} />;
  if (screen === "deviceSetup") return <DeviceTagSetup studentTag={studentDeviceTag} onDone={() => { setDeviceSetupComplete(true); open("studentHome"); }} />;
  if (screen === "adminLogin") return <AdminAccess onBack={() => open("welcome")} onAuthenticated={(result, password) => { setRole("admin"); setAccountName(result.fullName); setLocalAdminPassword(password); setLocalAdminUserId(result.userId); void utils.invalidate(); open(result.mustChangePassword ? "changeAdminPassword" : "adminHome"); }} />;
  if (screen === "changeAdminPassword" && localAdminUserId) return <AdminPasswordChange userId={localAdminUserId} currentPassword={localAdminPassword} onChanged={(nextPassword) => { setLocalAdminPassword(nextPassword); open("adminHome"); }} />;

  const mainScreen = role === "student" ? "studentHome" : "adminHome";
  const titles: Record<Exclude<Screen, "welcome" | "studentHome" | "adminHome">, string> = {
    studentRecords: "Attendance log", code: "Attendance code", notices: "Notices", startSession: "Start attendance",
    liveSession: "Live attendance", adminRecords: "Attendance records", composeNotice: "New notice", manageInfo: "Manage information", profile: "Profile", studentLogin: "Student login", studentRegister: "Student registration", deviceSetup: "Device tag setup", adminLogin: "Administrator login", changeAdminPassword: "Change administrator password",
  };
  const heading = screen === "studentHome" ? getTimeGreeting() : screen === "adminHome" ? "Faculty desk" : titles[screen as keyof typeof titles];
  const subheading = screen === "studentHome" ? accountName || studentName : screen === "adminHome" ? accountName || "StudyMatrix Administrator" : "StudyMatrix Attendance";

  return <ScreenContainer edges={["top", "bottom", "left", "right"]} containerClassName="bg-background">
    <StatusBar barStyle="dark-content" />
    <Header title={heading} subtitle={subheading} isRoot={screen === "studentHome" || screen === "adminHome"} onBack={() => open(mainScreen)} onProfile={() => open("profile")} onMenu={() => setMenuOpen(true)} />
    <ScrollView ref={scrollRef} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      {screen === "studentHome" ? <StudentHome classDivision={studentClassDivision} onOpen={open} deviceSetupComplete={deviceSetupComplete} testState={bluetoothTestState} testMessage={bluetoothTestMessage} onFixDeviceName={() => { setDeviceSetupComplete(false); open("deviceSetup"); }} onTestBluetooth={() => { if (bluetoothToastTimer.current) clearTimeout(bluetoothToastTimer.current); setBluetoothTestState("testing"); setBluetoothTestMessage("Checking Bluetooth availability and applying your StudyMatrix device name…"); void setStudyMatrixDeviceName(studentDeviceTag).then(() => { setDeviceSetupComplete(true); if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); setBluetoothTestState("success"); setBluetoothTestMessage(`Bluetooth test passed. Your Android Bluetooth name is ${studentDeviceTag}; a faculty scan provides final attendance verification.`); bluetoothToastTimer.current = setTimeout(() => { setBluetoothTestState("idle"); setBluetoothTestMessage(null); }, 6000); }, (error) => { if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error); setBluetoothTestState("error"); setBluetoothTestMessage(describeBluetoothDiscoveryError(error)); bluetoothToastTimer.current = setTimeout(() => { setBluetoothTestState("idle"); setBluetoothTestMessage(null); }, 6000); }); }} /> : null}
      {screen === "studentRecords" ? <StudentRecords /> : null}
      {screen === "code" ? <CodeEntry code={code} setCode={setCode} state={codeState} message={codeMessage} isSubmitting={markByCode.isPending} onSubmit={async (sessionId, subjectName) => {
        if (!sessionId) {
          setCodeState("error");
          setCodeMessage("No active attendance session is open for your class right now.");
          if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          return;
        }
        try {
          await markByCode.mutateAsync({ sessionId, code });
          setCodeState("success");
          setCodeMessage(`Attendance marked present for ${subjectName}.`);
          setCode("");
          void utils.attendance.studentHistory.invalidate();
          void utils.attendance.activeSession.invalidate();
          if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } catch (error) {
          setCodeState("error");
          setCodeMessage(error instanceof Error ? error.message : "That code is incorrect or has expired. Please check with faculty.");
          if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        }
      }} /> : null}
      {screen === "notices" ? <Notices classDivision={studentClassDivision} /> : null}
      {screen === "adminHome" ? <AdminHome onOpen={open} /> : null}
      {screen === "startSession" ? <StartSession onStart={(started) => { setActiveAdminSession(started); setScanState("idle"); setScanError(null); setDetectedCount(0); setDiscoveredTags([]); setMatchedStudents([]); setManualLinks([]); setExcludedStudentIds([]); open("liveSession"); }} /> : null}
      {screen === "liveSession" ? <LiveSession activeSession={activeAdminSession} scanState={scanState} detectedCount={detectedCount} scanError={scanError} matchedStudents={[...matchedStudents, ...manualLinks]} excludedStudentIds={excludedStudentIds} unmatchedTags={discoveredTags.filter((tag) => !matchedStudents.some((student) => student.deviceTag === tag) && !manualLinks.some((student) => student.deviceTag === tag))} onLinkUnmatched={(tag: string, candidates) => {
        const list = candidates.length > 0 ? candidates : [{ studentId: 0, fullName: "Aarav Patil", enrollmentNumber: "21CE045" }, { studentId: 0, fullName: "Isha Deshmukh", enrollmentNumber: "21CE051" }];
        Alert.alert("Manually link device", `Assign ${tag} to a student for this attendance review. This does not change the student’s saved device tag.`, [{ text: "Cancel", style: "cancel" }, ...list.slice(0, 4).map((student) => ({ text: `${student.fullName} (${student.enrollmentNumber})`, onPress: () => { setExcludedStudentIds((ids) => ids.filter((id) => id !== student.studentId)); setManualLinks((links) => [...links, { studentId: student.studentId, fullName: student.fullName, enrollmentNumber: student.enrollmentNumber, deviceTag: tag, manuallyLinked: true }]); setScanError(`Manual review: ${tag} linked to ${student.fullName} for this attendance session.`); } }))]);
      }} onToggleManualStudent={(student, isCurrentlyGood) => {
        const isMatchedOrManual = isCurrentlyGood;
        if (isMatchedOrManual) {
          setManualLinks((links) => links.filter((item) => item.enrollmentNumber !== student.enrollmentNumber));
          if (student.studentId > 0) setExcludedStudentIds((ids) => [...new Set([...ids, student.studentId])]);
        } else {
          setExcludedStudentIds((ids) => ids.filter((id) => id !== student.studentId));
          setManualLinks((links) => [...links.filter((item) => item.enrollmentNumber !== student.enrollmentNumber), { studentId: student.studentId, fullName: student.fullName, enrollmentNumber: student.enrollmentNumber, deviceTag: student.deviceTag, manuallyLinked: true }]);
        }
      }} onScan={async (simulatedStudents) => {
        const runId = scanRunRef.current + 1;
        scanRunRef.current = runId;
        setScanState("discovering");
        setScanError(null);
        setDetectedCount(0);
        setDiscoveredTags([]);
        setManualLinks([]);
        setExcludedStudentIds([]);
        try {
          const devices: Array<{ name: string; address: string; rssi: number }> = [];
          if (simulatedStudents && simulatedStudents.length > 0) {
            const rosterSubset = simulatedStudents.filter((s) => s.enrollmentNumber !== "21CE044" && s.enrollmentNumber !== "21CE048" && s.enrollmentNumber !== "21CE050");
            const activeSample = rosterSubset.length > 0 ? rosterSubset : simulatedStudents;
            for (let idx = 0; idx < activeSample.length; idx++) {
              await new Promise((resolve) => setTimeout(resolve, 260));
              if (runId !== scanRunRef.current) return;
              const student = activeSample[idx]!;
              const device = { name: student.deviceTag, address: `00:1A:7D:DA:71:${String(10 + idx)}`, rssi: -52 - (idx % 10) };
              devices.push(device);
              setDetectedCount(devices.length);
              setDiscoveredTags((tags) => [...new Set([...tags, device.name])]);
              setScanError(`Live detected device tags: ${devices.map((d) => d.name).join(", ")}`);
            }
          } else {
            const found = await scanStudyMatrixDevices((device) => {
              if (runId === scanRunRef.current) {
                setDetectedCount((count) => Math.max(count, count + (device.address ? 1 : 0)));
                setDiscoveredTags((tags) => [...new Set([...tags, device.name])]);
                setScanError((previous) => {
                  const knownTags = previous?.match(/SM-[A-Z0-9]+/g) ?? [];
                  const liveTags = [...new Set([...knownTags, device.name])];
                  return `Live detected device tags: ${liveTags.join(", ")}`;
                });
              }
            });
            devices.push(...found);
          }
          if (runId !== scanRunRef.current) return;
          setDetectedCount(devices.length);
          setMatchedStudents([]);
          const targetClass = activeAdminSession?.classDivision || "TY Computer A";
          if (localAdminPassword && devices.length > 0) {
            const matches = await bluetoothMatch.mutateAsync({ classDivision: targetClass, deviceTags: devices.map((device) => device.name), adminPassword: localAdminPassword });
            if (runId !== scanRunRef.current) return;
            setMatchedStudents(matches);
            setScanError(matches.length ? `Matched registered students: ${matches.map((student) => `${student.fullName} (${student.enrollmentNumber})`).join(", ")}. Faculty review is still required before submission.` : `No discovered device tag matched a registered student in ${targetClass}.`);
          } else if (devices.length === 0) {
            setScanError(`No StudyMatrix Bluetooth tags (SM-*) were discovered nearby for ${targetClass}.`);
          } else {
            setScanError("Devices were found, but student names can be resolved only after an administrator signs in.");
          }
          setScanState("complete");
          if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } catch (error) {
          if (runId !== scanRunRef.current) return;
          const message = describeBluetoothDiscoveryError(error);
          setScanError(message);
          setScanState("error");
          if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        }
      }} onCancel={async () => {
        scanRunRef.current += 1;
        try { await cancelStudyMatrixDiscovery(); } catch { /* the current scan may already have ended */ }
        setScanState("idle");
        setScanError("Discovery cancelled. You can start another scan when the student devices are ready.");
      }} onSubmit={async (rosterStudents, existingCodeIds) => {
        if (!activeAdminSession) {
          Alert.alert("Attendance locked", "Start a database-backed session first to submit final attendance.");
          open("adminHome");
          return;
        }
        const excludedSet = new Set(excludedStudentIds);
        const matchedIds = new Set([...matchedStudents, ...manualLinks].map((s) => s.studentId).filter((id): id is number => typeof id === "number" && id > 0 && !excludedSet.has(id)));
        const records = rosterStudents.map((student) => {
          if (excludedSet.has(student.studentId)) return { studentId: student.studentId, status: "absent" as const, method: "manual" as const };
          if (existingCodeIds.has(student.studentId)) return { studentId: student.studentId, status: "present" as const, method: "code" as const };
          if (matchedIds.has(student.studentId)) {
            const isBt = matchedStudents.some((m) => m.studentId === student.studentId);
            return { studentId: student.studentId, status: (isBt ? "present" : "manual") as "present" | "manual", method: (isBt ? "bluetooth" : "manual") as "bluetooth" | "manual" };
          }
          return { studentId: student.studentId, status: "absent" as const, method: "manual" as const };
        });
        try {
          await submitSessionMutation.mutateAsync({ sessionId: activeAdminSession.sessionId, records });
          await Promise.all([
            utils.attendance.dailyAbsences.invalidate(),
            utils.attendance.latestReport.invalidate(),
            utils.attendance.adminDashboard.invalidate(),
            utils.attendance.activeSession.invalidate(),
          ]);
          setActiveAdminSession(null);
          Alert.alert("Attendance saved", `Finalized ${records.length} student record${records.length === 1 ? "" : "s"} and closed the session.`);
          open("adminHome");
        } catch (error) {
          Alert.alert("Unable to submit attendance", error instanceof Error ? error.message : "Please try again.");
        }
      }} /> : null}
      {screen === "adminRecords" ? <AdminRecords /> : null}
      {screen === "composeNotice" ? <ComposeNotice sent={noticeSent} onSend={() => { setNoticeSent(true); void utils.notices.list.invalidate(); if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); }} /> : null}
      {screen === "manageInfo" ? <ManageInfo /> : null}
      {screen === "profile" ? <EnhancedProfile role={role} accountName={accountName} classDivision={studentClassDivision} deviceTagValue={studentDeviceTag} deviceSetupComplete={deviceSetupComplete} deviceVerified={deviceVerified} onTroubleshoot={() => { setDeviceSetupComplete(false); open("deviceSetup"); }} onExit={exitToWelcome} /> : null}
    </ScrollView>
    {(["studentHome", "studentRecords", "notices", "adminHome", "adminRecords"] as Screen[]).includes(screen) ? <BottomNav role={role} current={screen} onOpen={open} /> : null}
    {menuOpen ? <SideMenu role={role} accountName={accountName} classDivision={studentClassDivision} current={screen} onClose={() => setMenuOpen(false)} onOpen={(next) => { setMenuOpen(false); open(next); }} /> : null}
  </ScreenContainer>;
}

function Welcome({ onStudent, onAdmin }: { onStudent: () => void; onAdmin: () => void }) {
  const intro = useRef(new Animated.Value(1)).current;
  const backendTest = trpc.testing.status.useQuery(undefined, { enabled: false, retry: false });
  useEffect(() => {
    // Keep the crest visible on the first Android frame; its own subtle pulse provides motion.
    Animated.timing(intro, { toValue: 1, duration: 1, useNativeDriver: true }).start();
  }, [intro]);
  return <ScreenContainer edges={["top", "bottom", "left", "right"]}>
    <StatusBar barStyle="light-content" />
    <ScrollView contentContainerStyle={styles.welcomeScroll} showsVerticalScrollIndicator={false}>
      <View style={styles.welcomeHero}>
        <Animated.View style={[styles.welcomeBrandBlock, { opacity: intro, transform: [{ translateY: intro.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }]}>
          <AnimatedCollegeCrest size={122} />
          <Text style={styles.institute}>INSTITUTE OF CIVIL AND RURAL ENGINEERING</Text>
          <Text style={styles.department}>Computer Department</Text>
          <Text style={styles.product}>StudyMatrix</Text>
          <Text style={styles.productSub}>ATTENDANCE</Text>
          <Text style={styles.welcomeCopy}>A focused attendance workspace for students, faculty, and department administration.</Text>
        </Animated.View>
      </View>
      <View style={styles.welcomeActions}>
        <Text style={styles.choose}>Choose your workspace</Text>
        <Pressable onPress={onStudent} style={({ pressed }) => [styles.roleCard, pressed && styles.pressed]}><RoundIcon name="school" background="#F5EEDB" /><View style={styles.flex}><Text style={styles.roleName}>Student</Text><Text style={styles.roleDetail}>Register or sign in with your enrollment number and password.</Text></View><MaterialIcons name="chevron-right" size={24} color={colors.muted} /></Pressable>
        <Pressable onPress={onAdmin} style={({ pressed }) => [styles.roleCard, pressed && styles.pressed]}><RoundIcon name="admin-panel-settings" background="#F8EDEF" color={colors.maroon} /><View style={styles.flex}><Text style={styles.roleName}>Faculty & Administration</Text><Text style={styles.roleDetail}>Secure administrator access for sessions, records, and catalog management.</Text></View><MaterialIcons name="chevron-right" size={24} color={colors.muted} /></Pressable>
        <Pressable disabled={backendTest.isFetching} onPress={() => { void backendTest.refetch(); }} style={({ pressed }) => [styles.backendTestCard, backendTest.isFetching && styles.disabledCard, pressed && !backendTest.isFetching && styles.pressed]}><RoundIcon name="cloud-done" background="#EAF0F8" color={colors.navy} /><View style={styles.flex}><Text style={styles.roleName}>{backendTest.isFetching ? "Testing backend connection…" : "Test backend connection"}</Text><Text style={styles.roleDetail}>Checks the live API and database safely without changing attendance data.</Text></View>{backendTest.isFetching ? <ActivityIndicator color={colors.navy} /> : <MaterialIcons name="play-circle-outline" size={24} color={colors.navy} />}</Pressable>
        {backendTest.data ? <Callout tone={backendTest.data.database === "connected" ? "success" : "error"} text={backendTest.data.database === "connected" ? "Backend test passed: the API is online and the attendance database is connected." : "The API is online, but the database is not reachable. Check the server database configuration before testing attendance."} /> : null}
        {backendTest.isError ? <Callout tone="error" text={backendTest.error?.message || "Unable to reach the backend API server."} /> : null}
        <Text style={styles.credit}>Developed by Vinayraj Kore · v1.0</Text>
      </View>
    </ScrollView>
  </ScreenContainer>;
}

type LocalLoginResult = { accountType: "student" | "admin"; userId: number; fullName: string; classDivision: string | null; deviceTag: string | null; deviceVerified: boolean; mustChangePassword: boolean; sessionToken?: string };

function AuthShell({ title, detail, onBack, children, loading }: { title: string; detail: string; onBack: () => void; children: any; loading?: string }) {
  return <ScreenContainer edges={["top", "bottom", "left", "right"]}>
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.flex}>
      <ScrollView contentContainerStyle={styles.authScroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <Pressable onPress={onBack} disabled={Boolean(loading)} style={({ pressed }) => [styles.authBack, pressed && styles.pressed]}><MaterialIcons name="arrow-back" size={22} color={colors.navy} /></Pressable>
        <Image accessibilityLabel="Institute of Civil and Rural Engineering college crest" source={collegeCrest} style={styles.authCollegeLogo} resizeMode="contain" />
        <Text style={styles.authTitle}>{title}</Text>
        <Text style={styles.authDetail}>{detail}</Text>
        <View style={styles.authCard}>{children}</View>
      </ScrollView>
      {loading ? <View style={styles.authLoadingOverlay}><BrandedLoader label={loading} /></View> : null}
    </KeyboardAvoidingView>
  </ScreenContainer>;
}

function DeviceTagSetup({ studentTag, onDone }: { studentTag: string; onDone: () => void }) { const [message, setMessage] = useState<string | null>(null); const openDeviceName = () => { if (Platform.OS !== "android") { setMessage("Open your device Bluetooth settings and set the visible device name to the tag shown above."); return; } void IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.DEVICE_NAME).then(() => setMessage("Android Settings opened. Enter the StudyMatrix device name exactly, then return here."), () => setMessage("Unable to open Device name Settings. Open Android Settings manually and search for Device name.")); }; return <AuthShell title="Set your Bluetooth device name" detail="This is a required one-time step for Bluetooth attendance discovery." onBack={onDone}><Text style={styles.setupLabel}>Your StudyMatrix device name</Text><View style={styles.deviceTagCard}><MaterialIcons name="bluetooth" size={25} color={colors.gold} /><Text style={styles.deviceTagText}>{studentTag}</Text></View><Text style={styles.setupCopy}>Tap Set device name. Android opens its protected Device name screen; type or paste the exact tag above, save it, turn Bluetooth on, then return to StudyMatrix.</Text><View style={styles.setupNotice}><MaterialIcons name="lock-outline" size={20} color={colors.navy} /><Text style={styles.setupNoticeText}>For privacy and security, Android does not allow StudyMatrix to rename your phone silently. You must confirm the change in system settings.</Text></View>{message ? <Callout tone="success" text={message} /> : null}<Button label="Set device name" icon="settings" tone="gold" onPress={openDeviceName} /><Pressable onPress={onDone} style={({ pressed }) => [styles.authLink, pressed && styles.pressed]}><Text style={styles.authLinkText}>I have set my device name</Text></Pressable></AuthShell>; }

function StudentAccess({ onBack, onAuthenticated, onRegister }: { onBack: () => void; onAuthenticated: (result: LocalLoginResult) => void; onRegister: () => void }) { const [enrollment, setEnrollment] = useState(""); const [password, setPassword] = useState(""); const [message, setMessage] = useState<string | null>(null); const login = trpc.auth.local.login.useMutation(); const submit = () => { if (!enrollment.trim() || !password) { setMessage("Enter your enrollment number and password."); return; } login.mutate({ identifier: enrollment.trim(), password }, { onSuccess: async (result) => { if (result.accountType !== "student") { setMessage("Use Administrator login for this account."); return; } if (result.sessionToken) await Auth.setSessionToken(result.sessionToken); onAuthenticated(result); }, onError: (error) => setMessage(error.message || "Unable to sign in.") }); }; return <AuthShell title="Student sign in" detail="Use the enrollment number and password created during registration." onBack={onBack} loading={login.isPending ? "Signing you in securely…" : undefined}><Text style={styles.fieldLabel}>Enrollment number</Text><TextInput value={enrollment} onChangeText={setEnrollment} autoCapitalize="characters" style={styles.input} placeholder="21CE045" placeholderTextColor="#98A2B3" /><Text style={styles.fieldLabel}>Password</Text><TextInput value={password} onChangeText={setPassword} secureTextEntry style={styles.input} placeholder="Your password" placeholderTextColor="#98A2B3" />{message ? <Callout tone="error" text={message} /> : null}<Button label={login.isPending ? "Signing in…" : "Sign in"} icon="login" onPress={submit} /><Pressable onPress={onRegister} disabled={login.isPending} style={({ pressed }) => [styles.authLink, pressed && styles.pressed]}><Text style={styles.authLinkText}>New student? Register your account</Text></Pressable></AuthShell>; }

function StudentRegistration({ onBack, onRegistered }: { onBack: () => void; onRegistered: (result: LocalLoginResult) => void }) { const [fullName, setFullName] = useState(""); const [enrollmentNumber, setEnrollmentNumber] = useState(""); const [rollNumber, setRollNumber] = useState(""); const [mobileNumber, setMobileNumber] = useState(""); const [classDivision, setClassDivision] = useState(""); const [password, setPassword] = useState(""); const [confirmPassword, setConfirmPassword] = useState(""); const [message, setMessage] = useState<string | null>(null); const register = trpc.auth.local.registerStudent.useMutation(); const submit = () => { if (![fullName, enrollmentNumber, rollNumber, mobileNumber, classDivision, password, confirmPassword].every((value) => value.trim())) { setMessage("Complete every registration field."); return; } if (password.length < 8) { setMessage("Use a password with at least 8 characters."); return; } if (password !== confirmPassword) { setMessage("Password confirmation does not match."); return; } register.mutate({ fullName, enrollmentNumber, rollNumber, mobileNumber, classDivision, password }, { onSuccess: async (result) => { if (result.sessionToken) await Auth.setSessionToken(result.sessionToken); onRegistered({ accountType: "student", userId: result.userId, fullName: result.fullName, classDivision: result.classDivision, deviceTag: result.deviceTag, deviceVerified: false, mustChangePassword: false, sessionToken: result.sessionToken }); }, onError: (error) => setMessage(error.message || "Unable to register the student account.") }); }; return <AuthShell title="Student registration" detail="Your enrollment number creates the unique StudyMatrix Bluetooth tag." onBack={onBack} loading={register.isPending ? "Creating your student account…" : undefined}><Text style={styles.fieldLabel}>Full name</Text><TextInput value={fullName} onChangeText={setFullName} style={styles.input} placeholder="Student full name" placeholderTextColor="#98A2B3" /><Text style={styles.fieldLabel}>Enrollment number</Text><TextInput value={enrollmentNumber} onChangeText={setEnrollmentNumber} autoCapitalize="characters" style={styles.input} placeholder="21CE045" placeholderTextColor="#98A2B3" /><View style={styles.twoFields}><View style={styles.flex}><Text style={styles.fieldLabel}>Roll number</Text><TextInput value={rollNumber} onChangeText={setRollNumber} style={styles.input} placeholder="45" placeholderTextColor="#98A2B3" /></View><View style={styles.flex}><Text style={styles.fieldLabel}>Class / division</Text><TextInput value={classDivision} onChangeText={setClassDivision} style={styles.input} placeholder="TY Computer A" placeholderTextColor="#98A2B3" /></View></View><Text style={styles.fieldLabel}>Mobile number</Text><TextInput value={mobileNumber} onChangeText={setMobileNumber} keyboardType="phone-pad" style={styles.input} placeholder="Mobile number" placeholderTextColor="#98A2B3" /><Text style={styles.fieldLabel}>Password</Text><TextInput value={password} onChangeText={setPassword} secureTextEntry style={styles.input} placeholder="At least 8 characters" placeholderTextColor="#98A2B3" /><Text style={styles.fieldLabel}>Confirm password</Text><TextInput value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry style={styles.input} placeholder="Re-enter password" placeholderTextColor="#98A2B3" />{message ? <Callout tone="error" text={message} /> : null}<Button label={register.isPending ? "Creating account…" : "Create student account"} icon="person-add" onPress={submit} /></AuthShell>; }

function AdminAccess({ onBack, onAuthenticated }: { onBack: () => void; onAuthenticated: (result: LocalLoginResult, password: string) => void }) { const [password, setPassword] = useState(""); const [message, setMessage] = useState<string | null>(null); const login = trpc.auth.local.login.useMutation(); const submit = () => { if (!password) { setMessage("Enter the administrator password."); return; } login.mutate({ identifier: "ADMIN", password }, { onSuccess: async (result) => { if (result.accountType !== "admin") { setMessage("This account is not an administrator account."); return; } if (result.sessionToken) await Auth.setSessionToken(result.sessionToken); onAuthenticated(result, password); }, onError: (error) => setMessage(error.message || "Administrator login failed.") }); }; return <AuthShell title="Administrator login" detail="The initial password is admin@2026. You will be asked to change it after first login." onBack={onBack} loading={login.isPending ? "Opening the faculty workspace…" : undefined}><Text style={styles.fieldLabel}>Administrator password</Text><TextInput value={password} onChangeText={setPassword} secureTextEntry style={styles.input} placeholder="Administrator password" placeholderTextColor="#98A2B3" />{message ? <Callout tone="error" text={message} /> : null}<Button label={login.isPending ? "Signing in…" : "Administrator sign in"} icon="admin-panel-settings" tone="maroon" onPress={submit} /></AuthShell>; }

function AdminPasswordChange({ userId, currentPassword, onChanged }: { userId: number; currentPassword: string; onChanged: (nextPassword: string) => void }) { const [nextPassword, setNextPassword] = useState(""); const [confirmPassword, setConfirmPassword] = useState(""); const [message, setMessage] = useState<string | null>(null); const change = trpc.auth.local.changeAdminPassword.useMutation(); const submit = () => { if (nextPassword.length < 8) { setMessage("Use a new password with at least 8 characters."); return; } if (nextPassword !== confirmPassword) { setMessage("Password confirmation does not match."); return; } change.mutate({ userId, currentPassword, nextPassword }, { onSuccess: () => onChanged(nextPassword), onError: (error) => setMessage(error.message || "Unable to change administrator password.") }); }; return <AuthShell title="Change administrator password" detail="Replace the initial password before using administrator tools." onBack={() => { }} loading={change.isPending ? "Saving your new password…" : undefined}><Text style={styles.fieldLabel}>New password</Text><TextInput value={nextPassword} onChangeText={setNextPassword} secureTextEntry style={styles.input} placeholder="At least 8 characters" placeholderTextColor="#98A2B3" /><Text style={styles.fieldLabel}>Confirm new password</Text><TextInput value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry style={styles.input} placeholder="Re-enter password" placeholderTextColor="#98A2B3" />{message ? <Callout tone="error" text={message} /> : null}<Button label={change.isPending ? "Saving password…" : "Save new password"} icon="lock" tone="maroon" onPress={submit} /></AuthShell>; }

function Header({ title, subtitle, isRoot, onBack, onProfile, onMenu }: { title: string; subtitle: string; isRoot: boolean; onBack: () => void; onProfile: () => void; onMenu: () => void }) {
  return <View style={styles.header}>
    {isRoot ? <Pressable onPress={onMenu} style={({ pressed }) => [styles.mark, pressed && styles.pressed]}><MaterialIcons name="menu" size={22} color={colors.gold} /></Pressable> : <Pressable onPress={onBack} style={({ pressed }) => [styles.headerIcon, pressed && styles.pressed]}><MaterialIcons name="arrow-back" size={22} color={colors.navy} /></Pressable>}
    <View style={[styles.flex, styles.headerCopy]}><Text style={styles.headerTitle}>{title}</Text><Text style={styles.headerSub}>{subtitle}</Text></View>
    <Pressable onPress={onProfile} style={({ pressed }) => [styles.headerIcon, pressed && styles.pressed]}><MaterialIcons name="person-outline" size={22} color={colors.navy} /></Pressable>
  </View>;
}

function getInitials(name: string, fallback: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("");
}

function SideMenu({ role, accountName, classDivision, current, onOpen, onClose }: { role: Role; accountName: string; classDivision: string; current: Screen; onOpen: (screen: Screen) => void; onClose: () => void }) {
  const student = role === "student";
  const displayName = accountName || (student ? studentName : "StudyMatrix Administrator");
  const initials = getInitials(displayName, student ? "ST" : "AD");
  const items = student ? [{ label: "Dashboard", icon: "home" as IconName, screen: "studentHome" as Screen }, { label: "Attendance history", icon: "insights" as IconName, screen: "studentRecords" as Screen }, { label: "Notices", icon: "campaign" as IconName, screen: "notices" as Screen }] : [{ label: "Faculty desk", icon: "home" as IconName, screen: "adminHome" as Screen }, { label: "Start attendance", icon: "play-circle-outline" as IconName, screen: "startSession" as Screen }, { label: "Manage information", icon: "edit-note" as IconName, screen: "manageInfo" as Screen }, { label: "Attendance reports", icon: "assessment" as IconName, screen: "adminRecords" as Screen }, { label: "New notice", icon: "campaign" as IconName, screen: "composeNotice" as Screen }];
  return <View style={styles.drawerOverlay}><Pressable onPress={onClose} style={styles.drawerScrim} /><View style={styles.drawer}><View style={styles.drawerHeader}><Pressable onPress={() => onOpen("profile")} style={({ pressed }) => [styles.drawerProfile, pressed && styles.pressed]}><View style={styles.drawerAvatar}><Text style={styles.drawerAvatarText}>{initials}</Text></View><View style={styles.flex}><Text style={styles.drawerName}>{displayName}</Text><Text style={styles.drawerRole}>{student ? `Student · ${classDivision}` : "Faculty administrator"}</Text></View><MaterialIcons name="chevron-right" size={22} color="#D1DBE8" /></Pressable><Pressable onPress={onClose} style={({ pressed }) => [styles.drawerClose, pressed && styles.pressed]}><MaterialIcons name="close" size={20} color={colors.navy} /></Pressable></View><View style={styles.drawerList}>{items.map((item) => <Pressable key={item.label} onPress={() => onOpen(item.screen)} style={({ pressed }) => [styles.drawerItem, current === item.screen && styles.drawerItemActive, pressed && styles.pressed]}><MaterialIcons name={item.icon} size={21} color={current === item.screen ? colors.gold : colors.navy} /><Text style={[styles.drawerItemText, current === item.screen && styles.drawerItemTextActive]}>{item.label}</Text></Pressable>)}</View><View style={styles.drawerFooter}><MaterialIcons name="info-outline" size={17} color={colors.muted} /><Text style={styles.drawerFooterText}>StudyMatrix Attendance · v1.0</Text></View></View></View>;
}

function StudentHome({ classDivision, onOpen, deviceSetupComplete, testState, testMessage, onFixDeviceName, onTestBluetooth }: { classDivision: string; onOpen: (screen: Screen) => void; deviceSetupComplete: boolean; testState: "idle" | "testing" | "success" | "error"; testMessage: string | null; onFixDeviceName: () => void; onTestBluetooth: () => void }) {
  const [reminderMessage, setReminderMessage] = useState<string | null>(null);
  const activeSessionQuery = trpc.attendance.activeSession.useQuery(undefined, { retry: false, refetchInterval: 8000 });
  const historyQuery = trpc.attendance.studentHistory.useQuery({ startDate: "2020-01-01", endDate: "2030-12-31" }, { retry: false });
  const noticesQuery = trpc.notices.list.useQuery({ classDivision }, { retry: false });

  const historyRows = historyQuery.data ?? [];
  const totalLectures = historyRows.length;
  const attendedLectures = historyRows.filter((r) => r.status === "present" || r.status === "manual").length;
  const overallPct = totalLectures > 0 ? `${((attendedLectures / totalLectures) * 100).toFixed(1)}%` : "0.0%";
  const dynamicSubjects = summarizeSubjects(historyRows);
  const displaySubjects = dynamicSubjects.length > 0 ? dynamicSubjects : studentSubjects;
  const activeSession = activeSessionQuery.data;
  const noticeCount = noticesQuery.data?.length ?? 0;

  const enableReminder = () => { void scheduleAttendanceReminder(buildUpcomingSession("student")).then((result) => setReminderMessage(result.message)).catch(() => setReminderMessage("Unable to schedule a reminder. Check Android notification settings and try again.")); };
  return <>
    <View style={styles.studentHero}><View><Text style={styles.eyebrow}>STUDENT DASHBOARD</Text><Text style={styles.bigPercent}>{totalLectures > 0 ? overallPct : "—"}</Text><Text style={styles.heroMeta}>{totalLectures > 0 ? `${attendedLectures} of ${totalLectures} lectures attended` : `${classDivision} · Ready for sessions`}</Text></View><View style={styles.daysRing}><Text style={styles.daysNumber}>{totalLectures}</Text><Text style={styles.daysLabel}>SESSIONS</Text></View></View>
    {!deviceSetupComplete ? <Pressable onPress={onFixDeviceName} style={({ pressed }) => [styles.deviceReminder, pressed && styles.pressed]}><RoundIcon name="bluetooth-searching" background="#F8EDEF" color={colors.maroon} /><View style={styles.flex}><Text style={styles.promptTitle}>Finish Bluetooth device setup</Text><Text style={styles.smallMuted}>Your phone name must match your StudyMatrix device tag for automatic attendance.</Text></View><MaterialIcons name="chevron-right" size={22} color={colors.maroon} /></Pressable> : null}
    <Pressable disabled={testState === "testing"} onPress={onTestBluetooth} style={({ pressed }) => [styles.reminderCard, testState === "testing" && styles.disabledCard, pressed && testState !== "testing" && styles.pressed]}>{testState === "testing" ? <View style={styles.testSpinner}><ActivityIndicator size="small" color="#FFFFFF" /></View> : <RoundIcon name="bluetooth-connected" background="#E7F5EE" color={colors.green} />}<View style={styles.flex}><Text style={styles.promptTitle}>{testState === "testing" ? "Testing your Bluetooth…" : "Test My Bluetooth"}</Text><Text style={styles.smallMuted}>{testState === "testing" ? "Please keep the app open while your phone name is checked." : "Check Bluetooth availability and set this phone’s required StudyMatrix name."}</Text></View>{testState === "testing" ? <Text style={styles.testingLabel}>Testing</Text> : <MaterialIcons name="chevron-right" size={22} color={colors.muted} />}</Pressable>
    {testMessage && testState !== "testing" ? <BluetoothTestToast state={testState} message={testMessage} /> : null}
    <View style={styles.sessionCard}><View style={[styles.sessionIcon, !activeSession && { backgroundColor: colors.navy }]}><MaterialIcons name="sensors" size={22} color="#FFFFFF" /></View><View style={styles.flex}><Text style={styles.sessionEyebrow}>{activeSession ? `LIVE NOW · ${activeSession.subjectCode}` : `CLASS · ${classDivision}`}</Text><Text style={styles.sessionTitle}>{activeSession ? `${activeSession.subjectName} attendance is open` : "No active attendance session"}</Text><Text style={styles.sessionMeta}>{activeSession ? `${activeSession.room || "Classroom"} · ${activeSession.teacherName || "Faculty"}` : "Start a faculty session or check back during lecture hours"}</Text></View></View>
    <Button label="Enter attendance code" icon="dialpad" tone="gold" onPress={() => onOpen("code")} />
    <Pressable onPress={enableReminder} style={({ pressed }) => [styles.reminderCard, pressed && styles.pressed]}><RoundIcon name="notifications-active" background="#EAF0F8" color={colors.navy} /><View style={styles.flex}><Text style={styles.promptTitle}>Enable session reminder</Text><Text style={styles.smallMuted}>Get a reminder before your next attendance session.</Text></View><MaterialIcons name="chevron-right" size={22} color={colors.muted} /></Pressable>
    {reminderMessage ? <Callout tone={reminderMessage.includes("scheduled") || reminderMessage.includes("enabled") ? "success" : "error"} text={reminderMessage} /> : null}
    <Title action="View log" onAction={() => onOpen("studentRecords")}>Subject attendance</Title>
    {displaySubjects.map((subject) => <View style={styles.subjectRow} key={subject.code}><View style={[styles.dot, { backgroundColor: subject.color }]} /><View style={styles.flex}><Text style={styles.subjectName}>{subject.name}</Text><Text style={styles.smallMuted}>{subject.code} · {subject.attended}/{subject.total} lectures</Text></View><Text style={styles.subjectPct}>{Math.round((subject.attended / subject.total) * 100)}%</Text></View>)}
    <Pressable onPress={() => onOpen("notices")} style={({ pressed }) => [styles.noticePrompt, pressed && styles.pressed]}><RoundIcon name="notifications-none" background="#F8EDEF" color={colors.maroon} /><View style={styles.flex}><Text style={styles.promptTitle}>{noticeCount === 1 ? "1 department notice" : `${noticeCount} department notices`}</Text><Text style={styles.smallMuted}>{noticesQuery.data?.[0]?.title ?? "View announcements and timetable updates."}</Text></View><Text style={styles.titleAction}>Open</Text></Pressable>
  </>;
}

function StudentRecords() {
  const todayYear = new Date().getFullYear();
  const [startDate, setStartDate] = useState(`${todayYear}-01-01`);
  const [endDate, setEndDate] = useState(`${todayYear}-12-31`);
  const [classFilter, setClassFilter] = useState("");
  const [subjectFilter, setSubjectFilter] = useState("");
  const historyQuery = trpc.attendance.studentHistory.useQuery({ startDate, endDate }, { retry: false });
  const allRecords = historyQuery.data
    ? historyQuery.data.map((record) => ({ date: record.date, subject: record.subject, code: record.code, classDivision: record.classDivision, status: record.status, method: record.method }))
    : studentRecords.map((record) => ({ ...record, code: "CS-301", classDivision: "TY Computer A" }));
  const records = allRecords.filter((record) => (!classFilter.trim() || record.classDivision.toLowerCase().includes(classFilter.trim().toLowerCase())) && (!subjectFilter.trim() || record.subject.toLowerCase().includes(subjectFilter.trim().toLowerCase())));
  const trend = records.slice().reverse();
  const chartRecords = trend.slice(-8);
  const dynamicBreakdown = summarizeSubjects(records);
  const subjectBreakdown = dynamicBreakdown.length > 0 ? dynamicBreakdown : (historyQuery.data ? [] : studentSubjects);

  return <><View style={styles.info}><MaterialIcons name="analytics" size={21} color={colors.navy} /><Text style={styles.infoText}>Filter the graph by date range, class, and subject to review recorded attendance.</Text></View><Title>Attendance history</Title><View style={styles.rangeRow}><View style={styles.flex}><Text style={styles.rangeLabel}>From</Text><TextInput value={startDate} onChangeText={setStartDate} style={styles.rangeInput} placeholder="YYYY-MM-DD" placeholderTextColor="#98A2B3" /></View><View style={styles.flex}><Text style={styles.rangeLabel}>To</Text><TextInput value={endDate} onChangeText={setEndDate} style={styles.rangeInput} placeholder="YYYY-MM-DD" placeholderTextColor="#98A2B3" /></View></View><View style={styles.rangeRow}><View style={styles.flex}><Text style={styles.rangeLabel}>Class filter</Text><TextInput value={classFilter} onChangeText={setClassFilter} style={styles.rangeInput} placeholder="All classes" placeholderTextColor="#98A2B3" /></View><View style={styles.flex}><Text style={styles.rangeLabel}>Subject filter</Text><TextInput value={subjectFilter} onChangeText={setSubjectFilter} style={styles.rangeInput} placeholder="All subjects" placeholderTextColor="#98A2B3" /></View></View><View style={styles.historyCard}><View style={styles.historyHeading}><View><Text style={styles.subjectName}>Recent lecture pattern</Text><Text style={styles.smallMuted}>{startDate} to {endDate}</Text></View><Text style={styles.historyLegend}>PRESENT</Text></View><View style={styles.chart}>{chartRecords.map((record, index) => { const present = record.status === "present" || record.status === "manual"; return <View key={`${record.date}-${record.subject}-${index}`} style={styles.chartColumn}><View style={styles.chartTrack}><View style={[styles.chartBar, { height: present ? "86%" : "16%", backgroundColor: present ? colors.green : colors.maroon }]} /></View><Text style={styles.chartLabel}>{record.date.split("-").pop() ?? record.date.split(" ")[0]}</Text></View>; })}</View>{records.length === 0 ? <Text style={styles.rangeStatus}>No attendance records found for the selected filters.</Text> : null}{historyQuery.isFetching ? <Text style={styles.rangeStatus}>Updating range…</Text> : null}</View><Title>Recent activity</Title>{records.length === 0 ? <Text style={styles.smallMuted}>No attendance activity recorded yet.</Text> : records.map((record, index) => <RecordLine key={`${record.date}-${record.subject}-${index}`} name={record.subject} description={`${record.date}${record.method ? ` · ${record.method}` : ""}`} isPresent={record.status === "present" || record.status === "manual"} />)}<Title>Subject breakdown</Title>{subjectBreakdown.length === 0 ? <Text style={styles.smallMuted}>Subject summaries appear once sessions are recorded.</Text> : subjectBreakdown.map((subject) => { const percentage = Math.round((subject.attended / subject.total) * 100); return <View style={styles.breakdown} key={subject.code + subject.name}><View style={styles.flex}><Text style={styles.subjectName}>{subject.name}</Text><Text style={styles.smallMuted}>{subject.attended} of {subject.total} lectures</Text></View><View style={styles.breakdownRight}><Text style={styles.subjectPct}>{percentage}%</Text><View style={styles.track}><View style={[styles.fill, { width: `${percentage}%`, backgroundColor: subject.color }]} /></View></View></View>; })}</>;
}

function CodeEntry({ code, setCode, state, message, isSubmitting, onSubmit }: { code: string; setCode: (code: string) => void; state: "idle" | "success" | "error"; message: string | null; isSubmitting: boolean; onSubmit: (sessionId: number | null, subjectName: string) => void }) {
  const activeSessionQuery = trpc.attendance.activeSession.useQuery(undefined, { retry: false });
  const activeSession = activeSessionQuery.data;
  return <View style={styles.codeScreen}><View style={styles.keyIcon}><MaterialIcons name="vpn-key" size={32} color={colors.gold} /></View><Text style={styles.codeTitle}>Enter the six-digit code</Text><Text style={styles.codeCopy}>{activeSession ? `Active session: ${activeSession.subjectName} (${activeSession.classDivision}). Enter the faculty code below.` : "Ask your faculty member for the code shown during an active attendance session."}</Text><TextInput value={code} onChangeText={(value) => setCode(value.replace(/[^0-9]/g, "").slice(0, 6))} keyboardType="number-pad" placeholder="••••••" placeholderTextColor="#B8B2A8" maxLength={6} style={styles.codeInput} textAlign="center" /><Button label={isSubmitting ? "Verifying…" : "Verify attendance"} icon="verified-user" onPress={() => onSubmit(activeSession?.sessionId ?? null, activeSession?.subjectName ?? "Lecture")} />{state === "success" && message ? <Callout tone="success" text={message} /> : null}{state === "error" && message ? <Callout tone="error" text={message} /> : null}<View style={styles.hint}><MaterialIcons name="info-outline" size={20} color={colors.navy} /><Text style={styles.hintText}>The code expires when the faculty session closes. Device discovery remains the faster option when available.</Text></View></View>;
}

function Callout({ tone, text }: { tone: "success" | "error"; text: string }) { const good = tone === "success"; return <View style={[styles.callout, { backgroundColor: good ? "#E7F5EE" : "#FCE8E6" }]}><MaterialIcons name={good ? "check-circle" : "error-outline"} size={21} color={good ? colors.green : "#B42318"} /><Text style={[styles.calloutText, { color: good ? colors.green : "#B42318" }]}>{text}</Text></View>; }
function BluetoothTestToast({ state, message }: { state: "idle" | "success" | "error"; message: string }) { const success = state === "success"; return <View accessibilityRole="alert" style={[styles.bluetoothToast, { backgroundColor: success ? "#E7F5EE" : "#FCE8E6", borderColor: success ? "#A8D8BE" : "#F2B8B5" }]}><MaterialIcons name={success ? "check-circle" : "error-outline"} size={21} color={success ? colors.green : "#B42318"} /><View style={styles.flex}><Text style={[styles.toastTitle, { color: success ? colors.green : "#B42318" }]}>{success ? "Bluetooth test successful" : "Bluetooth test needs attention"}</Text><Text style={[styles.toastText, { color: success ? colors.green : "#B42318" }]}>{message}</Text></View></View>; }

function Notices({ classDivision }: { classDivision: string }) {
  const noticesQuery = trpc.notices.list.useQuery({ classDivision }, { retry: false });
  const items = noticesQuery.data ?? [];
  if (noticesQuery.isLoading) return <BrandedLoader label="Loading department notices…" compact />;
  if (items.length === 0) return <View style={styles.info}><MaterialIcons name="campaign" size={21} color={colors.navy} /><Text style={styles.infoText}>No notices have been posted for {classDivision} yet.</Text></View>;
  return <>{items.map((item, idx) => <Notice key={item.id} accent={idx % 2 === 0 ? colors.gold : colors.maroon} date={`${new Date(item.createdAt).toLocaleDateString()} · ${item.targetClass === "all" ? "ALL CLASSES" : item.targetClass}`} title={item.title} body={item.body} author={`Posted by ${item.authorName ?? "Faculty Administrator"}`} />)}</>;
}
function Notice({ accent, date, title, body, author }: { accent: string; date: string; title: string; body: string; author: string }) { return <View style={styles.notice}><View style={[styles.noticeAccent, { backgroundColor: accent }]} /><View style={styles.noticeBody}><Text style={styles.noticeDate}>{date}</Text><Text style={styles.noticeTitle}>{title}</Text><Text style={styles.noticeText}>{body}</Text><Text style={styles.noticeAuthor}>{author}</Text></View></View>; }

function AdminHome({ onOpen }: { onOpen: (screen: Screen) => void }) {
  const [reminderMessage, setReminderMessage] = useState<string | null>(null);
  const dashboardQuery = trpc.attendance.adminDashboard.useQuery(undefined, { retry: false });
  const stats = dashboardQuery.data;
  const subjectsList = stats?.subjects ?? [];
  const enableReminder = () => { void scheduleAttendanceReminder(buildUpcomingSession("faculty")).then((result) => setReminderMessage(result.message)).catch(() => setReminderMessage("Unable to schedule a reminder. Check Android notification settings and try again.")); };
  return <>
    <View style={styles.adminHero}><Text style={styles.eyebrow}>{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }).toUpperCase()}</Text><Text style={styles.adminTitle}>Ready for today’s classes?</Text><Text style={styles.adminCopy}>{stats ? `You have ${stats.subjects.length} saved subject${stats.subjects.length === 1 ? "" : "s"} and ${stats.activeSessionCount} open attendance session${stats.activeSessionCount === 1 ? "" : "s"}.` : "Start an attendance session or manage your subject catalog."}</Text><Button label="Start attendance" icon="play-circle-outline" tone="gold" onPress={() => onOpen("startSession")} /></View>
    <Pressable onPress={enableReminder} style={({ pressed }) => [styles.reminderCard, pressed && styles.pressed]}><RoundIcon name="notifications-active" background="#EAF0F8" color={colors.navy} /><View style={styles.flex}><Text style={styles.promptTitle}>Set faculty session reminder</Text><Text style={styles.smallMuted}>Get ready to open attendance before your next class.</Text></View><MaterialIcons name="chevron-right" size={22} color={colors.muted} /></Pressable>
    {reminderMessage ? <Callout tone={reminderMessage.includes("scheduled") || reminderMessage.includes("enabled") ? "success" : "error"} text={reminderMessage} /> : null}
    <View style={styles.grid}><Pressable onPress={() => onOpen("adminRecords")} style={({ pressed }) => [styles.quickCard, pressed && styles.pressed]}><RoundIcon name="assessment" /><Text style={styles.quickTitle}>Records</Text><Text style={styles.smallMuted}>Review & export</Text></Pressable><Pressable onPress={() => onOpen("composeNotice")} style={({ pressed }) => [styles.quickCard, pressed && styles.pressed]}><RoundIcon name="campaign" background="#F8EDEF" color={colors.maroon} /><Text style={styles.quickTitle}>Notice</Text><Text style={styles.smallMuted}>Message a class</Text></Pressable></View>
    <Title action="Manage" onAction={() => onOpen("manageInfo")}>Today’s timetable</Title>
    {subjectsList.length > 0
      ? subjectsList.map((item, idx) => <Timetable key={item.id} time={item.startTime} subject={item.name} meta={`${item.code} · ${item.classDivision} · ${item.room}`} next={idx === 0} maroon={idx % 2 === 1} />)
      : <><Timetable time="10:30" subject="Data Structures" meta="CS-301 · TY Computer A · Room 204" next /><Timetable time="13:30" subject="Database Systems" meta="CS-302 · TY Computer B · Room 102" maroon /></>}
    <Title>Department snapshot</Title>
    <View style={styles.metrics}><Metric value={`${stats?.averagePercentage ?? 0}%`} label="Dept. average" /><Metric value={`${stats?.activeFacultyCount ?? 1}`} label="Faculty active" /><Metric value={`${stats?.totalStudents ?? 0}`} label="Students enrolled" /></View>
  </>;
}
function Timetable({ time, subject, meta, next, maroon }: { time: string; subject: string; meta: string; next?: boolean; maroon?: boolean }) { return <View style={styles.timetable}><Text style={styles.time}>{time}</Text><View style={[styles.timeLine, { backgroundColor: maroon ? colors.maroon : colors.gold }]} /><View style={styles.flex}><Text style={styles.subjectName}>{subject}</Text><Text style={styles.timetableMeta}>{meta}</Text></View>{next ? <View style={styles.nextPill}><Text style={styles.nextText}>NEXT</Text></View> : null}</View>; }
function Metric({ value, label }: { value: string; label: string }) { return <View style={styles.metric}><Text style={styles.metricValue}>{value}</Text><Text style={styles.metricLabel}>{label}</Text></View>; }

function StartSession({ onStart }: { onStart: (session: ActiveAdminSession) => void }) {
  const catalogQuery = trpc.catalog.list.useQuery(undefined, { retry: false });
  const startSessionMutation = trpc.attendance.startSession.useMutation();
  const catalog = catalogQuery.data?.map((item) => ({ id: item.id as number | null, name: item.name, teacherName: item.teacherName, classDivision: item.classDivision, room: item.room, startTime: item.startTime })) ?? [{ id: null, name: "Data Structures", teacherName: "Prof. Meera Kulkarni", classDivision: "TY Computer A", room: "Room 204", startTime: "10:30" }, { id: null, name: "Database Systems", teacherName: "Prof. Anil Deshmukh", classDivision: "TY Computer B", room: "Room 102", startTime: "13:30" }];
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | null>(null);
  const [subject, setSubject] = useState("Data Structures");
  const [teacherName, setTeacherName] = useState("Prof. Meera Kulkarni");
  const [classDivision, setClassDivision] = useState("TY Computer A");
  const [room, setRoom] = useState("Room 204");
  const [date, setDate] = useState(new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
  const [timeSlot, setTimeSlot] = useState("10:30");
  const [reminderMinutes, setReminderMinutes] = useState("10");
  const [audience, setAudience] = useState<"student" | "faculty">("student");
  const [notificationMessage, setNotificationMessage] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const applyCatalogEntry = (entry: typeof catalog[number]) => { setSelectedSubjectId(entry.id); setSubject(entry.name); setTeacherName(entry.teacherName); setClassDivision(entry.classDivision); setRoom(entry.room); setTimeSlot(entry.startTime); };
  useEffect(() => {
    const first = catalogQuery.data?.[0];
    if (first && selectedSubjectId === null) {
      setSelectedSubjectId(first.id);
      setSubject(first.name);
      setTeacherName(first.teacherName);
      setClassDivision(first.classDivision);
      setRoom(first.room);
      setTimeSlot(first.startTime);
    }
  }, [catalogQuery.data, selectedSubjectId]);

  const selectTeacher = (value: string) => { const entry = catalog.find((item) => item.teacherName === value && (item.classDivision === classDivision || item.name === subject)) ?? catalog.find((item) => item.teacherName === value); if (entry) applyCatalogEntry(entry); };
  const selectClass = (value: string) => { const entry = catalog.find((item) => item.classDivision === value && (item.teacherName === teacherName || item.name === subject)) ?? catalog.find((item) => item.classDivision === value); if (entry) applyCatalogEntry(entry); };

  const scheduleFromAdmin = () => {
    const minutes = Number(reminderMinutes);
    const startsAt = new Date(`${date}T${timeSlot}:00`);
    if (!subject.trim() || !teacherName.trim() || !classDivision.trim() || !room.trim()) { setNotificationMessage("Add a subject, teacher, class/division, and room before scheduling the reminder."); return; }
    if (Number.isNaN(startsAt.getTime()) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(timeSlot)) { setNotificationMessage("Enter a valid date and 24-hour time slot, for example 2026-08-18 and 10:30."); return; }
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 120) { setNotificationMessage("Reminder timing must be a whole number between 1 and 120 minutes."); return; }
    const sessionId = `${audience}-${subject.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${date}-${timeSlot}`;
    void scheduleAttendanceReminder({ sessionId, audience, subject: subject.trim(), teacherName: teacherName.trim(), classDivision: classDivision.trim(), room: room.trim(), startsAt, reminderMinutes: minutes }).then((result) => setNotificationMessage(result.message)).catch(() => setNotificationMessage("Unable to schedule this reminder. Check Android notification settings and try again."));
  };

  const launchLiveSession = async () => {
    setSessionError(null);
    const dbMatch = catalogQuery.data?.find((item) => item.id === selectedSubjectId) ?? catalogQuery.data?.find((item) => item.name === subject && item.classDivision === classDivision);
    if (!dbMatch) {
      setSessionError("Save a subject in Manage information before opening a live database session.");
      return;
    }
    try {
      const started = await startSessionMutation.mutateAsync({ subjectId: dbMatch.id, classDivision: dbMatch.classDivision });
      onStart({
        sessionId: started.sessionId,
        subjectId: dbMatch.id,
        subjectName: dbMatch.name,
        classDivision: dbMatch.classDivision,
        code: started.code,
        codeExpiresAt: new Date(started.codeExpiresAt),
      });
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : "Unable to start attendance session.");
    }
  };

  return <><View style={styles.info}><MaterialIcons name="notifications-active" size={21} color={colors.navy} /><Text style={styles.infoText}>Choose a saved subject, teacher, and class. The room and timetable start time are applied from the catalog.</Text></View>{catalogQuery.isFetching ? <Text style={styles.rangeStatus}>Refreshing saved catalog…</Text> : null}<CatalogSelector label="Subject" value={subject} options={[...new Set(catalog.map((item) => item.name))]} onSelect={(value) => { const entry = catalog.find((item) => item.name === value); if (entry) applyCatalogEntry(entry); }} /><CatalogSelector label="Teacher name" value={teacherName} options={[...new Set(catalog.map((item) => item.teacherName))]} onSelect={selectTeacher} /><CatalogSelector label="Class / division" value={classDivision} options={[...new Set(catalog.map((item) => item.classDivision))]} onSelect={selectClass} /><Field label="Room (from catalog)" value={room} /><View style={styles.twoFields}><View style={styles.flex}><Text style={styles.fieldLabel}>Session date</Text><TextInput value={date} onChangeText={setDate} style={styles.input} placeholder="YYYY-MM-DD" placeholderTextColor="#98A2B3" /></View><View style={styles.flex}><Text style={styles.fieldLabel}>Time slot</Text><TextInput value={timeSlot} onChangeText={setTimeSlot} style={styles.input} placeholder="HH:MM" placeholderTextColor="#98A2B3" keyboardType="numbers-and-punctuation" /></View></View><Text style={styles.fieldLabel}>Notification audience</Text><View style={styles.audienceRow}><Pressable onPress={() => setAudience("student")} style={({ pressed }) => [styles.audienceChoice, audience === "student" && styles.audienceChoiceActive, pressed && styles.pressed]}><MaterialIcons name="school" size={18} color={audience === "student" ? "#FFFFFF" : colors.navy} /><Text style={[styles.audienceText, audience === "student" && styles.audienceTextActive]}>Students</Text></Pressable><Pressable onPress={() => setAudience("faculty")} style={({ pressed }) => [styles.audienceChoice, audience === "faculty" && styles.audienceChoiceActive, pressed && styles.pressed]}><MaterialIcons name="admin-panel-settings" size={18} color={audience === "faculty" ? "#FFFFFF" : colors.navy} /><Text style={[styles.audienceText, audience === "faculty" && styles.audienceTextActive]}>Faculty</Text></Pressable></View><Text style={styles.fieldLabel}>Remind before (minutes)</Text><TextInput value={reminderMinutes} onChangeText={setReminderMinutes} style={styles.input} keyboardType="number-pad" placeholder="10" placeholderTextColor="#98A2B3" /><View style={styles.fallback}><RoundIcon name="schedule" background="#F5EEDB" color="#9A6C0D" /><View style={styles.flex}><Text style={styles.fallbackTitle}>Reminder preview</Text><Text style={styles.smallMuted}>{subject || "Subject"} · {teacherName || "Teacher"} · {classDivision || "Class"} · {date} at {timeSlot}</Text></View></View>{notificationMessage ? <Callout tone={notificationMessage.includes("scheduled") ? "success" : "error"} text={notificationMessage} /> : null}<Button label={`Schedule ${audience} reminder`} icon="notifications-active" tone="gold" onPress={scheduleFromAdmin} /><View style={styles.gap} /><Text style={styles.fieldLabel}>Attendance fallback</Text><View style={styles.fallback}><RoundIcon name="password" background="#E7F5EE" color={colors.green} /><View style={styles.flex}><Text style={styles.fallbackTitle}>Code will be available</Text><Text style={styles.smallMuted}>A one-time six-digit code expires after 10 minutes.</Text></View></View>{sessionError ? <Callout tone="error" text={sessionError} /> : null}<Button label={startSessionMutation.isPending ? "Opening session…" : "Open attendance session"} icon="play-arrow" onPress={() => { void launchLiveSession(); }} /></>;
}
function CatalogSelector({ label, value, options, onSelect }: { label: string; value: string; options: string[]; onSelect: (value: string) => void }) { const [open, setOpen] = useState(false); return <><Text style={styles.fieldLabel}>{label}</Text><Pressable onPress={() => setOpen((current) => !current)} style={({ pressed }) => [styles.field, pressed && styles.pressed]}><Text style={styles.fieldText}>{value}</Text><MaterialIcons name={open ? "expand-less" : "expand-more"} size={22} color={colors.muted} /></Pressable>{open ? <View style={styles.selectorOptions}>{options.map((option) => <Pressable key={option} onPress={() => { onSelect(option); setOpen(false); }} style={({ pressed }) => [styles.selectorOption, option === value && styles.selectorOptionActive, pressed && styles.pressed]}><Text style={[styles.selectorOptionText, option === value && styles.selectorOptionTextActive]}>{option}</Text>{option === value ? <MaterialIcons name="check" size={18} color="#FFFFFF" /> : null}</Pressable>)}</View> : null}</>; }
function Field({ label, value }: { label: string; value: string }) { return <><Text style={styles.fieldLabel}>{label}</Text><View style={styles.field}><Text style={styles.fieldText}>{value}</Text><MaterialIcons name="expand-more" size={22} color={colors.muted} /></View></>; }

type ManagedSubject = { id: number | string; subject: string; code: string; teacher: string; classDivision: string; room: string; timeSlot: string };

function ManageInfo() {
  const catalogQuery = trpc.catalog.list.useQuery(undefined, { retry: false });
  const catalogCreate = trpc.catalog.create.useMutation();
  const catalogUpdate = trpc.catalog.update.useMutation();
  const catalogDelete = trpc.catalog.delete.useMutation();
  const fallbackItems: ManagedSubject[] = [{ id: "cs301", subject: "Data Structures", code: "CS-301", teacher: "Prof. Meera Kulkarni", classDivision: "TY Computer A", room: "Room 204", timeSlot: "10:30–11:30" }, { id: "cs302", subject: "Database Systems", code: "CS-302", teacher: "Prof. Anil Deshmukh", classDivision: "TY Computer B", room: "Room 102", timeSlot: "13:30–14:30" }];
  const databaseItems: ManagedSubject[] | undefined = catalogQuery.data?.map((item) => ({ id: item.id, subject: item.name, code: item.code, teacher: item.teacherName, classDivision: item.classDivision, room: item.room, timeSlot: `${item.startTime}–${item.endTime}` }));
  const items = databaseItems ?? fallbackItems;
  const [subject, setSubject] = useState(""); const [code, setCode] = useState(""); const [teacher, setTeacher] = useState(""); const [classDivision, setClassDivision] = useState(""); const [room, setRoom] = useState(""); const [timeSlot, setTimeSlot] = useState(""); const [editingId, setEditingId] = useState<number | null>(null); const [message, setMessage] = useState<string | null>(null);
  const save = () => {
    if (![subject, code, teacher, classDivision, room, timeSlot].every((value) => value.trim())) { setMessage("Complete the subject, code, teacher, class, room, and time slot before saving."); return; }
    const [startTime, endTime] = timeSlot.split(/[–-]/).map((value) => value.trim());
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime ?? "") || !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime ?? "")) { setMessage("Use a 24-hour time slot such as 10:30–11:30."); return; }
    const payload = { name: subject.trim(), code: code.trim(), teacherName: teacher.trim(), classDivision: classDivision.trim(), room: room.trim(), dayOfWeek: 1, startTime, endTime };
    const onSuccess = () => { void catalogQuery.refetch(); setSubject(""); setCode(""); setTeacher(""); setClassDivision(""); setRoom(""); setTimeSlot(""); setEditingId(null); setMessage(editingId ? "Subject information updated in the shared database." : "Subject information saved to the shared database."); };
    const onError = (error: unknown) => setMessage(error instanceof Error && error.message ? error.message : "Unable to save subject information. Sign in as a faculty administrator and try again.");
    if (editingId) catalogUpdate.mutate({ id: editingId, ...payload }, { onSuccess, onError }); else catalogCreate.mutate(payload, { onSuccess, onError });
  };
  const edit = (item: ManagedSubject) => { if (typeof item.id !== "number") { setMessage("Sign in as a faculty administrator to edit database records."); return; } setEditingId(item.id); setSubject(item.subject); setCode(item.code); setTeacher(item.teacher); setClassDivision(item.classDivision); setRoom(item.room); setTimeSlot(item.timeSlot); setMessage("Editing saved subject information."); };
  const remove = (item: ManagedSubject) => { const subjectId = item.id; if (typeof subjectId !== "number") { setMessage("Sign in as a faculty administrator to delete database records."); return; } Alert.alert("Delete subject?", `Delete ${item.subject}? Subjects with attendance sessions are protected to preserve history.`, [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: () => catalogDelete.mutate({ id: subjectId }, { onSuccess: () => { void catalogQuery.refetch(); setMessage("Subject removed from the shared database."); }, onError: (error) => setMessage(error.message || "Unable to delete this subject.") }) }]); };
  const saving = catalogCreate.isPending || catalogUpdate.isPending;
  return <><View style={styles.info}><MaterialIcons name="edit-note" size={21} color={colors.navy} /><Text style={styles.infoText}>Changes are stored in the shared database and are available for attendance sessions, reminders, notices, and reports.</Text></View><Text style={styles.fieldLabel}>Subject name</Text><TextInput value={subject} onChangeText={setSubject} style={styles.input} placeholder="e.g. Operating Systems" placeholderTextColor="#98A2B3" /><View style={styles.twoFields}><View style={styles.flex}><Text style={styles.fieldLabel}>Subject code</Text><TextInput value={code} onChangeText={setCode} style={styles.input} placeholder="CS-304" placeholderTextColor="#98A2B3" /></View><View style={styles.flex}><Text style={styles.fieldLabel}>Time slot</Text><TextInput value={timeSlot} onChangeText={setTimeSlot} style={styles.input} placeholder="10:30–11:30" placeholderTextColor="#98A2B3" /></View></View><Text style={styles.fieldLabel}>Teacher name</Text><TextInput value={teacher} onChangeText={setTeacher} style={styles.input} placeholder="e.g. Prof. A. Kulkarni" placeholderTextColor="#98A2B3" /><View style={styles.twoFields}><View style={styles.flex}><Text style={styles.fieldLabel}>Class / division</Text><TextInput value={classDivision} onChangeText={setClassDivision} style={styles.input} placeholder="TY Computer A" placeholderTextColor="#98A2B3" /></View><View style={styles.flex}><Text style={styles.fieldLabel}>Room number</Text><TextInput value={room} onChangeText={setRoom} style={styles.input} placeholder="Room 204" placeholderTextColor="#98A2B3" /></View></View>{message ? <Callout tone={message.includes("saved") || message.includes("updated") || message.includes("removed") ? "success" : "error"} text={message} /> : null}<Button label={saving ? "Saving subject…" : editingId ? "Update subject information" : "Save subject information"} icon="save" tone="maroon" onPress={save} />{editingId ? <Pressable onPress={() => { setEditingId(null); setSubject(""); setCode(""); setTeacher(""); setClassDivision(""); setRoom(""); setTimeSlot(""); setMessage(null); }} style={({ pressed }) => [styles.cancelEdit, pressed && styles.pressed]}><Text style={styles.cancelEditText}>Cancel edit</Text></Pressable> : null}<Title>Managed subjects</Title>{catalogQuery.isLoading ? <ActivityIndicator color={colors.navy} /> : items.map((item) => <View style={styles.catalogCard} key={item.id}><View style={[styles.catalogCode, { backgroundColor: item.code === "CS-301" ? "#F5EEDB" : "#EAF0F8" }]}><Text style={styles.catalogCodeText}>{item.code}</Text></View><View style={styles.flex}><Text style={styles.subjectName}>{item.subject}</Text><Text style={styles.smallMuted}>{item.teacher} · {item.classDivision}</Text><Text style={styles.smallMuted}>{item.room} · {item.timeSlot}</Text></View><View style={styles.catalogActions}><Pressable onPress={() => edit(item)} style={({ pressed }) => [styles.catalogAction, pressed && styles.pressed]}><MaterialIcons name="edit" size={18} color={colors.navy} /></Pressable><Pressable onPress={() => remove(item)} style={({ pressed }) => [styles.catalogAction, styles.deleteAction, pressed && styles.pressed]}><MaterialIcons name="delete-outline" size={18} color="#B42318" /></Pressable></View></View>)}</>;
}

function LiveSession({
  activeSession,
  scanState,
  detectedCount,
  scanError,
  matchedStudents,
  excludedStudentIds,
  unmatchedTags,
  onLinkUnmatched,
  onToggleManualStudent,
  onScan,
  onCancel,
  onSubmit,
}: {
  activeSession: ActiveAdminSession | null;
  scanState: ScanState;
  detectedCount: number;
  scanError: string | null;
  matchedStudents: Array<{ studentId?: number; fullName: string; enrollmentNumber: string; deviceTag: string; manuallyLinked?: boolean }>;
  excludedStudentIds: number[];
  unmatchedTags: string[];
  onLinkUnmatched: (tag: string, candidates: Array<{ studentId: number; fullName: string; enrollmentNumber: string }>) => void;
  onToggleManualStudent: (student: { studentId: number; fullName: string; enrollmentNumber: string; deviceTag: string }, isCurrentlyGood: boolean) => void;
  onScan: (simulatedStudents?: Array<{ studentId: number; fullName: string; enrollmentNumber: string; deviceTag: string }>) => void;
  onCancel: () => void;
  onSubmit: (rosterStudents: Array<{ studentId: number; fullName: string; enrollmentNumber: string; deviceTag: string }>, existingCodeIds: Set<number>) => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!activeSession) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [activeSession]);
  const targetClass = activeSession?.classDivision ?? "TY Computer A";
  const studentsQuery = trpc.attendance.studentsInClass.useQuery({ classDivision: targetClass }, { retry: false });
  const sessionRecordsQuery = trpc.attendance.sessionRecords.useQuery({ sessionId: activeSession?.sessionId ?? 1 }, { enabled: Boolean(activeSession?.sessionId), retry: false, refetchInterval: 5000 });
  const classStudents = studentsQuery.data ?? [];
  const excludedSet = new Set(excludedStudentIds);
  const codeMarkedIds = new Set((sessionRecordsQuery.data ?? []).filter((r) => !excludedSet.has(r.studentId) && (r.status === "present" || r.status === "manual")).map((r) => r.studentId));
  const totalExpected = classStudents.length > 0 ? classStudents.length : 32;
  const matchedTagSet = new Set(matchedStudents.filter((s) => !s.studentId || !excludedSet.has(s.studentId)).map((s) => s.deviceTag));
  const presentCount = classStudents.length > 0
    ? classStudents.filter((s) => !excludedSet.has(s.studentId) && (matchedTagSet.has(s.deviceTag) || codeMarkedIds.has(s.studentId))).length
    : (scanState === "complete" || scanState === "discovering" ? detectedCount : 0);

  const remainingSec = activeSession ? Math.min(600, Math.max(0, Math.floor((activeSession.codeExpiresAt.getTime() - nowMs) / 1000))) : 498;
  const timerLabel = `${String(Math.floor(remainingSec / 60)).padStart(2, "0")}:${String(remainingSec % 60).padStart(2, "0")}`;

  const discovering = scanState === "discovering";
  const complete = scanState === "complete";
  const headline = discovering ? "Searching nearby device tags" : complete ? "Discovery complete" : scanState === "error" ? "Discovery needs attention" : "Ready to scan nearby devices";
  const detail = discovering ? `${detectedCount} StudyMatrix tag${detectedCount === 1 ? "" : "s"} found so far. Keep student phones discoverable.` : complete ? `${detectedCount} StudyMatrix device tag${detectedCount === 1 ? "" : "s"} detected in the active roster.` : scanState === "error" ? "Review the guidance below, then try the scan again." : "Use Bluetooth device tags to mark expected students present.";

  return <>
    <View style={styles.liveHeading}>
      <View style={styles.flex}><Text style={styles.liveTitle} numberOfLines={2}>{activeSession?.subjectName ?? "Data Structures"}</Text><Text style={styles.smallMuted}>{targetClass} · Live session</Text></View>
      <View style={styles.timer}><MaterialIcons name="timer" size={16} color={colors.maroon} /><Text style={styles.timerText}>{timerLabel}</Text></View>
    </View>
    {activeSession ? <View style={styles.fallback}><RoundIcon name="vpn-key" background="#F5EEDB" color="#9A6C0D" /><View style={styles.flex}><Text style={styles.fallbackTitle}>Attendance fallback code: {activeSession.code}</Text><Text style={styles.smallMuted}>Share this 6-digit code with students who cannot use Bluetooth discovery.</Text></View></View> : null}
    <View style={styles.scanCard}><View style={[styles.scanOrb, discovering && { backgroundColor: colors.green }, scanState === "error" && { backgroundColor: colors.maroon }]}>{discovering ? <ActivityIndicator color="#FFFFFF" size="large" /> : <MaterialIcons name={complete ? "check" : scanState === "error" ? "error-outline" : "bluetooth-searching"} size={35} color="#FFFFFF" />}</View><View style={styles.flex}><Text style={styles.scanTitle}>{headline}</Text><Text style={styles.scanText}>{detail}</Text></View>{discovering ? <Pressable onPress={onCancel} style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}><Text style={styles.cancelButtonText}>Cancel</Text></Pressable> : <Pressable onPress={() => onScan(classStudents)} onLongPress={() => { feedback(); onScan(); }} style={({ pressed }) => [styles.scanButton, pressed && styles.pressed]}><Text style={styles.scanButtonText}>{scanState === "error" ? "Try again" : complete ? "Scan again" : "Scan"}</Text></Pressable>}</View>
    {scanError ? <Callout tone={scanState === "error" ? "error" : "success"} text={scanError} /> : null}
    <View style={styles.stats}><Stat value={`${presentCount} / ${totalExpected}`} label="Present" /><View style={styles.statLine} /><Stat value={`${unmatchedTags.length}`} label="Unmatched" /><View style={styles.statLine} /><Stat value={`${Math.max(0, totalExpected - presentCount)}`} label="Not seen" /></View>
    <Title action="Mark reviewed" onAction={() => Alert.alert("Roster updated", "All displayed students are ready for faculty review.")}>{classStudents.length ? "Class roster (tap to toggle)" : matchedStudents.length ? "Live matched students" : "Roster review"}</Title>
    {classStudents.length > 0
      ? classStudents.map((student) => {
        const excluded = excludedSet.has(student.studentId);
        const isMatched = !excluded ? matchedStudents.find((m) => m.deviceTag === student.deviceTag || m.studentId === student.studentId) : undefined;
        const isCodeMarked = !excluded && codeMarkedIds.has(student.studentId);
        const good = Boolean(isMatched || isCodeMarked);
        const status = isCodeMarked ? "Code marked" : isMatched?.manuallyLinked ? "Manual link" : isMatched ? "Matched" : "Pending";
        return <Pressable key={student.studentId} onPress={() => onToggleManualStudent(student, good)} style={({ pressed }) => [pressed && styles.pressed]}>
          <Roster name={student.fullName} tag={`Roll ${student.rollNumber} · ${student.deviceTag}`} status={status} good={good} />
        </Pressable>;
      })
      : matchedStudents.length > 0
        ? matchedStudents.map((student) => <Roster key={student.deviceTag} name={student.fullName} tag={`${student.deviceTag} · ${student.enrollmentNumber}`} status={student.manuallyLinked ? "Manual link" : "Matched"} good />)
        : <><Roster name="Aarav Patil" tag="SM-21CE045" status={complete && detectedCount > 0 ? "Detected" : "Pending"} good={complete && detectedCount > 0} /><Roster name="Isha Deshmukh" tag="SM-21CE051" status={complete && detectedCount > 1 ? "Detected" : "Pending"} good={complete && detectedCount > 1} /><Roster name="Rohan Jadhav" tag="SM-21CE058" status="Manual review" /></>}
    {unmatchedTags.length ? <><Title>Unmatched devices</Title><Text style={styles.unmatchedHint}>These StudyMatrix tags were found, but are not registered to a matched student. Link one only after checking the student’s enrollment number.</Text>{unmatchedTags.map((tag) => <View style={styles.unmatchedDevice} key={tag}><RoundIcon name="bluetooth-searching" background="#FFF7E7" color="#9A6C0D" /><View style={styles.flex}><Text style={styles.subjectName}>{tag}</Text><Text style={styles.smallMuted}>Unmatched device tag</Text></View><Pressable onPress={() => onLinkUnmatched(tag, classStudents)} style={({ pressed }) => [styles.linkButton, pressed && styles.pressed]}><Text style={styles.linkButtonText}>Link</Text></Pressable></View>)}</> : null}
    <View style={styles.gap} />
    <Button label="Submit attendance" icon="lock-outline" tone="maroon" onPress={() => onSubmit(classStudents, codeMarkedIds)} />
  </>;
}
function Stat({ value, label }: { value: string; label: string }) { return <View><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>; }
function Roster({ name, tag, status, good = false }: { name: string; tag: string; status: string; good?: boolean }) { const initials = name.split(" ").filter(Boolean).map((item) => item[0]).join("").slice(0, 2); return <View style={styles.roster}><View style={[styles.avatar, { backgroundColor: good ? "#E7F5EE" : "#F8EDEF" }]}><Text style={[styles.avatarText, { color: good ? colors.green : colors.maroon }]}>{initials}</Text></View><View style={styles.flex}><Text style={styles.rosterName}>{name}</Text><Text style={styles.smallMuted}>{tag}</Text></View><View style={[styles.statusPill, { backgroundColor: good ? "#E7F5EE" : "#F8EDEF" }]}><Text style={[styles.statusPillText, { color: good ? colors.green : colors.maroon }]}>{status}</Text></View></View>; }

function AdminRecords() {
  const todayYear = new Date().getFullYear();
  const [startDate, setStartDate] = useState(`${todayYear}-01-01`);
  const [endDate, setEndDate] = useState(`${todayYear}-12-31`);
  const [classFilter, setClassFilter] = useState("");
  const [subjectFilter, setSubjectFilter] = useState("");
  const absencesQuery = trpc.attendance.dailyAbsences.useQuery({ startDate, endDate }, { retry: false });
  const latestReportQuery = trpc.attendance.latestReport.useQuery(undefined, { retry: false });
  const latest = latestReportQuery.data;
  const fallbackRows: AttendanceReport["rows"] = [{ student: "Aarav Patil", enrollmentNumber: "21CE045", status: "Present", method: "Bluetooth" }, { student: "Isha Deshmukh", enrollmentNumber: "21CE051", status: "Present", method: "Bluetooth" }, { student: "Rohan Jadhav", enrollmentNumber: "21CE058", status: "Manual", method: "Faculty override" }, { student: "Neha Shinde", enrollmentNumber: "21CE061", status: "Absent", method: "Not marked" }];
  const liveRows: AttendanceReport["rows"] | undefined = latest?.records.map((r) => ({
    student: r.studentName,
    enrollmentNumber: r.enrollmentNumber,
    status: r.status === "absent" ? "Absent" : r.status === "manual" ? "Manual" : "Present",
    method: r.method === "bluetooth" ? "Bluetooth" : r.method === "code" ? "Code" : r.method === "wifi" ? "Wi-Fi" : "Faculty override",
  }));
  const displayRows = liveRows && liveRows.length > 0 ? liveRows : fallbackRows;
  const presentCount = displayRows.filter((r) => r.status === "Present" || r.status === "Manual").length;
  const presentPct = displayRows.length > 0 ? Math.round((presentCount / displayRows.length) * 100) : 0;
  const report: AttendanceReport = {
    date: latest?.session.sessionDate ?? "18 Aug 2026",
    subject: latest?.session.subjectName ?? "Data Structures",
    classDivision: latest?.session.classDivision ?? "TY Computer A",
    rows: displayRows,
  };
  const fallbackDailyReport: DailyAttendanceReport = { date: "18 Aug 2026", lectures: [{ subject: "Data Structures", teacherName: "Prof. Meera Kulkarni", classDivision: "TY Computer A", room: "Room 204", timeSlot: "10:30–11:30", absentStudents: [{ name: "Neha Shinde", enrollmentNumber: "21CE061" }] }, { subject: "Database Systems", teacherName: "Prof. Anil Deshmukh", classDivision: "TY Computer B", room: "Room 102", timeSlot: "13:30–14:30", absentStudents: [{ name: "Vikram Pawar", enrollmentNumber: "21CE073" }, { name: "Sana Kulkarni", enrollmentNumber: "21CE077" }] }] };
  const filteredAbsences = absencesQuery.data?.filter((row) => (!classFilter.trim() || row.classDivision.toLowerCase().includes(classFilter.trim().toLowerCase())) && (!subjectFilter.trim() || row.subject.toLowerCase().includes(subjectFilter.trim().toLowerCase())));
  const dailyReport: DailyAttendanceReport = filteredAbsences ? { date: `${startDate} to ${endDate}`, lectures: Object.values(filteredAbsences.reduce<Record<string, DailyAttendanceReport["lectures"][number]>>((groups, row) => { const key = `${row.date}-${row.subject}-${row.startTime}`; const existing = groups[key] ?? { subject: `${row.subject} · ${row.date}`, teacherName: row.teacherName, classDivision: row.classDivision, room: row.room, timeSlot: `${row.startTime}–${row.endTime}`, absentStudents: [] }; existing.absentStudents.push({ name: row.studentName, enrollmentNumber: row.enrollmentNumber }); groups[key] = existing; return groups; }, {})) } : fallbackDailyReport;
  const exportPdf = () => { void shareAttendancePdf(report).catch((error) => Alert.alert("PDF export unavailable", error instanceof Error ? error.message : "Unable to create the attendance PDF")); };
  const exportDailyPdf = () => { void shareDailyAttendancePdf(dailyReport).catch((error) => Alert.alert("Daily PDF export unavailable", error instanceof Error ? error.message : "Unable to create the full-day PDF")); };
  const exportCsv = () => { void shareAttendanceCsv(report).catch((error) => Alert.alert("CSV export unavailable", error instanceof Error ? error.message : "Unable to create the attendance CSV")); };
  return <><View style={styles.rangeRow}><View style={styles.flex}><Text style={styles.rangeLabel}>Report from</Text><TextInput value={startDate} onChangeText={setStartDate} style={styles.rangeInput} placeholder="YYYY-MM-DD" placeholderTextColor="#98A2B3" /></View><View style={styles.flex}><Text style={styles.rangeLabel}>Report to</Text><TextInput value={endDate} onChangeText={setEndDate} style={styles.rangeInput} placeholder="YYYY-MM-DD" placeholderTextColor="#98A2B3" /></View></View><View style={styles.rangeRow}><View style={styles.flex}><Text style={styles.rangeLabel}>Class filter</Text><TextInput value={classFilter} onChangeText={setClassFilter} style={styles.rangeInput} placeholder="All classes" placeholderTextColor="#98A2B3" /></View><View style={styles.flex}><Text style={styles.rangeLabel}>Subject filter</Text><TextInput value={subjectFilter} onChangeText={setSubjectFilter} style={styles.rangeInput} placeholder="All subjects" placeholderTextColor="#98A2B3" /></View></View><View style={styles.filters}><View style={styles.filter}><MaterialIcons name="calendar-today" size={14} color={colors.navy} /><Text style={styles.filterText}>{startDate} to {endDate}</Text></View><View style={styles.filter}><Text style={styles.filterText}>{subjectFilter || "All subjects"}</Text><MaterialIcons name="filter-list" size={16} color={colors.navy} /></View></View><View style={styles.recordSummary}><View><Text style={styles.summaryValue}>{presentPct}%</Text><Text style={styles.summaryLabel}>Present</Text></View><View style={styles.summaryLine} /><View><Text style={styles.summaryValue}>{presentCount} / {displayRows.length}</Text><Text style={styles.summaryLabel}>Records finalised</Text></View></View><Title>{latest ? `${latest.session.subjectName} · ${latest.session.sessionDate}` : "Session records"}</Title>{displayRows.map((row) => <RecordLine key={`${row.enrollmentNumber}-${row.student}`} name={row.student} description={`${row.enrollmentNumber} · ${row.method}`} isPresent={row.status !== "Absent"} />)}<View style={styles.dailyReportCard}><RoundIcon name="summarize" background="#F5EEDB" color="#9A6C0D" /><View style={styles.flex}><Text style={styles.promptTitle}>Full-day absence report</Text><Text style={styles.smallMuted}>Groups absent students by the selected class, subject, date range, lecture, room, and teacher.</Text></View></View>{filteredAbsences && filteredAbsences.length === 0 ? <Text style={styles.rangeStatus}>No absences match the selected report filters.</Text> : null}{absencesQuery.isFetching ? <Text style={styles.rangeStatus}>Refreshing report range…</Text> : null}<Button label="Export selected-range PDF" icon="picture-as-pdf" tone="gold" onPress={exportDailyPdf} /><View style={styles.gap} /><Button label="Export this lecture PDF" icon="picture-as-pdf" tone="outline" onPress={exportPdf} /><View style={styles.gap} /><Button label="Export CSV" icon="table-chart" tone="outline" onPress={exportCsv} /></>;
}
function RecordLine({ name, description, isPresent }: { name: string; description: string; isPresent: boolean }) { return <View style={styles.recordLine}><View style={[styles.stateIcon, { backgroundColor: isPresent ? "#E7F5EE" : "#FCE8E6" }]}><MaterialIcons name={isPresent ? "check" : "close"} size={19} color={isPresent ? colors.green : "#B42318"} /></View><View style={styles.flex}><Text style={styles.subjectName}>{name}</Text><Text style={styles.smallMuted}>{description}</Text></View><Text style={[styles.presence, { color: isPresent ? colors.green : "#B42318" }]}>{isPresent ? "Present" : "Absent"}</Text></View>; }

function ComposeNotice({ sent, onSend }: { sent: boolean; onSend: () => void }) {
  const catalogQuery = trpc.catalog.list.useQuery(undefined, { retry: false });
  const createNotice = trpc.notices.create.useMutation();
  const classOptions = [...new Set(["all", "TY Computer A", "TY Computer B", ...(catalogQuery.data?.map((item) => item.classDivision) ?? [])])];
  const [targetClass, setTargetClass] = useState("TY Computer A");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const submit = () => {
    setErrorMsg(null);
    if (title.trim().length < 3 || message.trim().length < 3) {
      setErrorMsg("Enter a title and message of at least 3 characters.");
      return;
    }
    createNotice.mutate({ title: title.trim(), body: message.trim(), targetClass }, {
      onSuccess: () => {
        setTitle("");
        setMessage("");
        onSend();
      },
      onError: (err) => setErrorMsg(err.message || "Unable to post notice."),
    });
  };
  return <>
    <CatalogSelector label="Audience" value={targetClass === "all" ? "All classes" : targetClass} options={classOptions.map((c) => (c === "all" ? "All classes" : c))} onSelect={(val) => setTargetClass(val === "All classes" ? "all" : val)} />
    <Text style={styles.fieldLabel}>Title</Text>
    <TextInput value={title} onChangeText={setTitle} style={styles.input} placeholder="Notice title" placeholderTextColor="#98A2B3" />
    <Text style={styles.fieldLabel}>Message</Text>
    <TextInput value={message} onChangeText={setMessage} style={[styles.input, styles.messageInput]} placeholder="Write a clear, concise notice for students." placeholderTextColor="#98A2B3" multiline textAlignVertical="top" />
    {errorMsg ? <Callout tone="error" text={errorMsg} /> : null}
    {sent ? <Callout tone="success" text="Notice posted to the shared database and visible to students." /> : null}
    <Button label={createNotice.isPending ? "Sending notice…" : "Send notice"} icon="send" tone="maroon" onPress={submit} />
  </>;
}

function EnhancedProfile({ role, accountName, classDivision, deviceTagValue, deviceSetupComplete, deviceVerified, onTroubleshoot, onExit }: { role: Role; accountName: string; classDivision: string; deviceTagValue: string; deviceSetupComplete: boolean; deviceVerified: boolean; onTroubleshoot: () => void; onExit: () => void }) {
  const student = role === "student";
  const displayName = accountName || (student ? studentName : "StudyMatrix Administrator");
  const initials = getInitials(displayName, student ? "ST" : "AD");
  const [copied, setCopied] = useState(false);
  const historyQuery = trpc.attendance.studentHistory.useQuery({ startDate: "2020-01-01", endDate: "2030-12-31" }, { enabled: student, retry: false });
  const liveSubjects = summarizeSubjects(historyQuery.data ?? []);
  const graphSubjects = liveSubjects.length > 0 ? liveSubjects : studentSubjects;
  const totalSessions = graphSubjects.reduce((sum, s) => sum + s.total, 0);
  const totalAttended = graphSubjects.reduce((sum, s) => sum + s.attended, 0);
  const overallStatus = totalSessions === 0 || (totalAttended / totalSessions) * 100 >= 75 ? "ON TRACK" : "NEEDS FOCUS";
  const copyTag = () => { void Clipboard.setStringAsync(deviceTagValue).then(() => setCopied(true), () => Alert.alert("Copy unavailable", "Please select and copy the displayed device name manually.")); };
  return <><View style={styles.profile}><View style={styles.profileAvatar}><Text style={styles.profileInitials}>{initials}</Text></View><Text style={styles.profileName}>{displayName}</Text><Text style={styles.profileRole}>{student ? `Student · ${classDivision}` : "Faculty Admin"} · Computer Department</Text></View>{student ? <><View style={[styles.verificationBadge, { backgroundColor: deviceVerified ? "#E7F5EE" : "#FFF7E7" }]}><MaterialIcons name={deviceVerified ? "verified" : "schedule"} size={18} color={deviceVerified ? colors.green : "#9A6C0D"} /><Text style={[styles.verificationText, { color: deviceVerified ? colors.green : "#9A6C0D" }]}>{deviceVerified ? "Verified during the last faculty scan" : "Not yet verified by a faculty scan"}</Text></View><Title>Bluetooth attendance troubleshooting</Title><View style={styles.troubleshootCard}><RoundIcon name="bluetooth-searching" background="#EAF0F8" color={colors.navy} /><View style={styles.flex}><Text style={styles.promptTitle}>Required device name</Text><Text style={styles.deviceTagInline}>{deviceTagValue}</Text><Text style={styles.smallMuted}>{deviceSetupComplete ? "Setup marked complete. If detection fails, verify the phone name and discoverability." : "Setup is incomplete. Automatic Bluetooth attendance may not find this phone."}</Text></View></View>{copied ? <Callout tone="success" text="Bluetooth device name copied. Paste it exactly in Android Device name Settings." /> : null}<Button label="Copy Bluetooth name" icon="content-copy" tone="outline" onPress={copyTag} /><View style={styles.gap} /><Button label={deviceSetupComplete ? "Recheck device name setup" : "Set Bluetooth device name"} icon="settings" tone="gold" onPress={onTroubleshoot} /><Title>Attendance profile</Title><View style={styles.historyCard}><View style={styles.historyHeading}><View style={styles.flex}><Text style={styles.subjectName}>Subject attendance graph</Text><Text style={styles.smallMuted}>Percentage across current semester lectures.</Text></View><Text style={[styles.historyLegend, overallStatus !== "ON TRACK" && { color: colors.maroon }]}>{overallStatus}</Text></View><View style={styles.chart}>{graphSubjects.map((subject) => { const percentage = subject.total > 0 ? Math.round((subject.attended / subject.total) * 100) : 0; return <View key={subject.code} style={styles.chartColumn}><View style={styles.chartTrack}><View style={[styles.chartBar, { height: `${Math.max(percentage, 10)}%`, backgroundColor: subject.color }]} /></View><Text style={styles.chartLabel}>{subject.code.replace(/[^0-9A-Za-z]/g, "").slice(-3)}</Text></View>; })}</View></View></> : <View style={styles.profileItem}><RoundIcon name="bluetooth" background="#E7F5EE" color={colors.green} /><View style={styles.flex}><Text style={styles.profileItemTitle}>Nearby-device access</Text><Text style={styles.smallMuted}>Permission is requested when faculty starts a scan.</Text></View></View>}<View style={styles.profileItem}><RoundIcon name="info-outline" /><View style={styles.flex}><Text style={styles.profileItemTitle}>About StudyMatrix Attendance</Text><Text style={styles.smallMuted}>Version 1.0 · Developed by Vinayraj Kore</Text></View></View><Button label="Return to role selection" icon="logout" tone="outline" onPress={onExit} /></>;
}

function Profile({ role, onExit }: { role: Role; onExit: () => void }) { return <EnhancedProfile role={role} accountName="" classDivision="TY Computer A" deviceTagValue={deviceTag} deviceSetupComplete deviceVerified={false} onTroubleshoot={() => { }} onExit={onExit} />; }

function BottomNav({ role, current, onOpen }: { role: Role; current: Screen; onOpen: (screen: Screen) => void }) { const items = role === "student" ? [{ label: "Home", icon: "home" as IconName, screen: "studentHome" as Screen }, { label: "Records", icon: "calendar-month" as IconName, screen: "studentRecords" as Screen }, { label: "Notices", icon: "notifications-none" as IconName, screen: "notices" as Screen }] : [{ label: "Home", icon: "home" as IconName, screen: "adminHome" as Screen }, { label: "Records", icon: "assessment" as IconName, screen: "adminRecords" as Screen }, { label: "Notice", icon: "campaign" as IconName, screen: "composeNotice" as Screen }]; return <View style={styles.bottom}>{items.map((item) => <Pressable key={item.label} onPress={() => onOpen(item.screen)} style={({ pressed }) => [styles.navItem, pressed && styles.pressed]}><MaterialIcons name={item.icon} size={22} color={current === item.screen ? colors.gold : colors.muted} /><Text style={[styles.navText, current === item.screen && { color: colors.gold }]}>{item.label}</Text></Pressable>)}</View>; }

const styles = StyleSheet.create({
  flex: { flex: 1 }, pressed: { opacity: 0.74, transform: [{ scale: 0.98 }] },
  welcomeScroll: { flexGrow: 1, backgroundColor: colors.paper },
  welcomeHero: { minHeight: 298, backgroundColor: colors.navy, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingVertical: 16 }, seal: { width: 90, height: 90, borderRadius: 45, backgroundColor: colors.gold, alignItems: "center", justifyContent: "center", marginBottom: 20 }, collegeLogo: { width: 94, height: 94, marginBottom: 8 }, institute: { color: "#F6F2E9", fontWeight: "800", letterSpacing: 1.15, fontSize: 10, textAlign: "center" }, department: { color: "#D8CDAE", fontSize: 13, marginTop: 5 }, product: { color: "#FFFFFF", fontWeight: "900", fontSize: 30, marginTop: 10, letterSpacing: -0.7 }, productSub: { color: colors.gold, letterSpacing: 4.1, fontWeight: "900", fontSize: 11, marginTop: 2 }, welcomeCopy: { color: "#C9D2DF", fontSize: 13, textAlign: "center", lineHeight: 19, marginTop: 9, maxWidth: 310 },
  welcomeActions: { backgroundColor: colors.paper, flexGrow: 1, padding: 16, paddingBottom: 18 }, choose: { fontSize: 16, fontWeight: "900", color: colors.ink, marginBottom: 10 }, roleCard: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 18, padding: 13, flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 }, backendTestCard: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#B7C6D9", borderRadius: 18, padding: 13, flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 }, roleName: { color: colors.ink, fontSize: 15, fontWeight: "900" }, roleDetail: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 3 }, credit: { textAlign: "center", color: colors.muted, fontSize: 11, marginTop: 6 },
  header: { height: 70, paddingHorizontal: 18, flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.paper }, mark: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.navy, alignItems: "center", justifyContent: "center" }, markText: { color: colors.gold, fontWeight: "900", fontSize: 12 }, headerIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: "#EDF1F5", alignItems: "center", justifyContent: "center" }, headerCopy: { marginLeft: 11 }, headerTitle: { color: colors.ink, fontSize: 17, fontWeight: "900" }, headerSub: { color: colors.muted, fontSize: 12, marginTop: 1 },
  content: { padding: 18, paddingBottom: 30, backgroundColor: colors.paper, flexGrow: 1 }, roundIcon: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" }, button: { height: 50, borderRadius: 15, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center", paddingHorizontal: 18 }, buttonText: { fontSize: 14, fontWeight: "900" },
  studentHero: { backgroundColor: colors.navy, borderRadius: 23, padding: 21, flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }, eyebrow: { color: "#D8CDAE", fontSize: 10, letterSpacing: 1.15, fontWeight: "900" }, bigPercent: { color: "#FFFFFF", fontSize: 39, fontWeight: "900", letterSpacing: -1, marginTop: 3 }, heroMeta: { color: "#D1DBE8", fontSize: 12, marginTop: 2 }, daysRing: { width: 64, height: 64, borderRadius: 32, borderWidth: 5, borderColor: colors.gold, alignItems: "center", justifyContent: "center" }, daysNumber: { color: "#FFFFFF", fontWeight: "900", fontSize: 18 }, daysLabel: { color: "#D1DBE8", fontWeight: "900", fontSize: 8, letterSpacing: 0.8 },
  sessionCard: { flexDirection: "row", gap: 12, padding: 14, borderRadius: 18, borderWidth: 1, borderColor: colors.border, backgroundColor: "#FFFFFF", marginBottom: 13 }, sessionIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: colors.maroon, alignItems: "center", justifyContent: "center" }, sessionEyebrow: { color: colors.maroon, fontSize: 10, fontWeight: "900", letterSpacing: 0.7 }, sessionTitle: { color: colors.ink, fontSize: 14, fontWeight: "900", marginTop: 2 }, sessionMeta: { color: colors.muted, fontSize: 12, marginTop: 2 },
  reminderCard: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 17, padding: 14, marginTop: 13 }, disabledCard: { opacity: 0.78 }, testSpinner: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: colors.navy }, testingLabel: { color: colors.navy, fontSize: 11, fontWeight: "900" }, bluetoothToast: { width: "100%", borderWidth: 1, borderRadius: 15, padding: 14, marginTop: 11, flexDirection: "row", gap: 10, alignItems: "flex-start" }, toastTitle: { fontSize: 13, fontWeight: "900" }, toastText: { fontSize: 12, lineHeight: 17, fontWeight: "700", marginTop: 3 },
  titleRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 23, marginBottom: 10 }, sectionTitle: { color: colors.ink, fontSize: 17, fontWeight: "900" }, titleAction: { color: colors.maroon, fontSize: 13, fontWeight: "900" }, subjectRow: { flexDirection: "row", alignItems: "center", paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.border }, dot: { width: 10, height: 10, borderRadius: 5, marginRight: 11 }, subjectName: { color: colors.ink, fontSize: 14, fontWeight: "900" }, smallMuted: { color: colors.muted, fontSize: 12, marginTop: 3, lineHeight: 17 }, subjectPct: { color: colors.navy, fontSize: 18, fontWeight: "900" }, noticePrompt: { marginTop: 23, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#FFFDF8", borderWidth: 1, borderColor: colors.border, padding: 14, borderRadius: 18 }, promptTitle: { color: colors.ink, fontWeight: "900", fontSize: 14 },
  info: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 15, backgroundColor: "#EAF0F8", padding: 14, marginBottom: 18 }, infoText: { color: colors.navy, flex: 1, fontSize: 12, lineHeight: 17, fontWeight: "700" }, recordLine: { flexDirection: "row", alignItems: "center", gap: 11, paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: colors.border }, stateIcon: { width: 37, height: 37, borderRadius: 12, alignItems: "center", justifyContent: "center" }, presence: { fontSize: 12, fontWeight: "900" }, breakdown: { backgroundColor: "#FFFFFF", borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 10, flexDirection: "row", alignItems: "center" }, breakdownRight: { alignItems: "flex-end", width: 80 }, track: { height: 5, width: 76, backgroundColor: colors.border, overflow: "hidden", borderRadius: 4, marginTop: 5 }, fill: { height: "100%", borderRadius: 4 },
  codeScreen: { alignItems: "center", paddingTop: 14 }, keyIcon: { width: 78, height: 78, borderRadius: 39, backgroundColor: colors.navy, alignItems: "center", justifyContent: "center", marginBottom: 16 }, codeTitle: { color: colors.ink, fontSize: 22, fontWeight: "900", textAlign: "center" }, codeCopy: { color: colors.muted, textAlign: "center", fontSize: 14, lineHeight: 21, maxWidth: 302, marginTop: 8, marginBottom: 20 }, codeInput: { width: "100%", height: 67, borderWidth: 1.2, borderColor: colors.border, backgroundColor: "#FFFFFF", borderRadius: 16, color: colors.navy, fontSize: 27, fontWeight: "900", letterSpacing: 9, marginBottom: 13 }, callout: { width: "100%", borderRadius: 14, padding: 14, marginTop: 13, flexDirection: "row", gap: 9, alignItems: "center" }, calloutText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "800" }, hint: { width: "100%", backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 14, padding: 14, marginTop: 18, flexDirection: "row", gap: 9 }, hintText: { color: colors.muted, flex: 1, fontSize: 12, lineHeight: 18 },
  notice: { backgroundColor: "#FFFFFF", flexDirection: "row", borderWidth: 1, borderColor: colors.border, borderRadius: 17, overflow: "hidden", marginBottom: 12 }, noticeAccent: { width: 5 }, noticeBody: { flex: 1, padding: 16 }, noticeDate: { color: colors.maroon, fontSize: 10, letterSpacing: 0.8, fontWeight: "900" }, noticeTitle: { color: colors.ink, fontSize: 16, fontWeight: "900", marginTop: 5 }, noticeText: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 7 }, noticeAuthor: { color: colors.navy, fontSize: 11, fontWeight: "800", marginTop: 12 },
  adminHero: { backgroundColor: colors.navy, padding: 22, borderRadius: 23, marginBottom: 14 }, adminTitle: { color: "#FFFFFF", fontSize: 23, fontWeight: "900", marginTop: 6 }, adminCopy: { color: "#D1DBE8", fontSize: 13, lineHeight: 19, marginTop: 5, marginBottom: 17 }, grid: { flexDirection: "row", gap: 12 }, quickCard: { flex: 1, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 17, padding: 15 }, quickTitle: { color: colors.ink, fontSize: 14, fontWeight: "900", marginTop: 11 }, timetable: { flexDirection: "row", alignItems: "center", backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, padding: 14, borderRadius: 16, marginBottom: 9 }, time: { width: 41, color: colors.navy, fontSize: 13, fontWeight: "900" }, timeLine: { width: 3, height: 37, borderRadius: 3, marginHorizontal: 9 }, timetableMeta: { color: colors.muted, fontSize: 11, marginTop: 3 }, nextPill: { backgroundColor: "#F5EEDB", borderRadius: 7, paddingVertical: 5, paddingHorizontal: 8 }, nextText: { color: "#9A6C0D", fontSize: 9, letterSpacing: 0.8, fontWeight: "900" }, metrics: { flexDirection: "row", gap: 9 }, metric: { flex: 1, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 15, padding: 14, alignItems: "center" }, metricValue: { color: colors.navy, fontWeight: "900", fontSize: 20 }, metricLabel: { color: colors.muted, fontSize: 10, lineHeight: 14, textAlign: "center", marginTop: 4 },
  fieldLabel: { color: colors.ink, fontSize: 13, fontWeight: "900", marginBottom: 7, marginTop: 4 }, field: { height: 52, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 14, paddingHorizontal: 14, marginBottom: 18, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }, fieldText: { color: colors.ink, fontSize: 14, fontWeight: "800" }, twoFields: { flexDirection: "row", gap: 10 }, audienceRow: { flexDirection: "row", gap: 10, marginBottom: 17 }, audienceChoice: { flex: 1, height: 48, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: "#FFFFFF", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }, audienceChoiceActive: { backgroundColor: colors.navy, borderColor: colors.navy }, audienceText: { color: colors.navy, fontSize: 13, fontWeight: "900" }, audienceTextActive: { color: "#FFFFFF" }, fallback: { flexDirection: "row", gap: 11, alignItems: "center", backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 16, padding: 14, marginBottom: 23 }, fallbackTitle: { color: colors.ink, fontSize: 14, fontWeight: "900" },
  liveHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }, liveTitle: { color: colors.ink, fontSize: 20, fontWeight: "900" }, timer: { backgroundColor: "#F8EDEF", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7, flexDirection: "row", gap: 5, alignItems: "center" }, timerText: { color: colors.maroon, fontWeight: "900", fontSize: 13 }, scanCard: { backgroundColor: colors.navy, padding: 17, borderRadius: 21, flexDirection: "row", alignItems: "center", gap: 13 }, scanOrb: { width: 62, height: 62, borderRadius: 31, backgroundColor: colors.maroon, alignItems: "center", justifyContent: "center" }, scanTitle: { color: "#FFFFFF", fontSize: 14, fontWeight: "900" }, scanText: { color: "#D1DBE8", fontSize: 11, lineHeight: 16, marginTop: 3 }, scanButton: { paddingVertical: 9, paddingHorizontal: 12, borderRadius: 10, backgroundColor: colors.gold }, scanButtonText: { color: colors.navy, fontSize: 12, fontWeight: "900" }, cancelButton: { paddingVertical: 9, paddingHorizontal: 11, borderRadius: 10, borderWidth: 1, borderColor: "#D1DBE8" }, cancelButtonText: { color: "#FFFFFF", fontSize: 12, fontWeight: "900" }, stats: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 16, padding: 15, marginTop: 13 }, statValue: { color: colors.navy, fontWeight: "900", fontSize: 17, textAlign: "center" }, statLabel: { color: colors.muted, fontSize: 10, marginTop: 3, textAlign: "center" }, statLine: { width: 1, height: 32, backgroundColor: colors.border }, roster: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.border }, avatar: { width: 39, height: 39, borderRadius: 13, alignItems: "center", justifyContent: "center" }, avatarText: { fontWeight: "900", fontSize: 12 }, rosterName: { color: colors.ink, fontSize: 14, fontWeight: "900" }, statusPill: { borderRadius: 8, paddingVertical: 5, paddingHorizontal: 8 }, statusPillText: { fontSize: 10, fontWeight: "900" }, unmatchedHint: { color: colors.muted, fontSize: 12, lineHeight: 17, marginBottom: 4 }, unmatchedDevice: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.border }, linkButton: { backgroundColor: colors.navy, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9 }, linkButtonText: { color: "#FFFFFF", fontSize: 11, fontWeight: "900" },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 15 }, filter: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 10, flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 9, paddingHorizontal: 10 }, filterText: { color: colors.navy, fontSize: 11, fontWeight: "900" }, recordSummary: { backgroundColor: colors.navy, borderRadius: 18, padding: 18, flexDirection: "row", justifyContent: "space-around", alignItems: "center" }, summaryValue: { color: "#FFFFFF", fontSize: 23, fontWeight: "900", textAlign: "center" }, summaryLabel: { color: "#D1DBE8", fontSize: 11, marginTop: 4, textAlign: "center" }, summaryLine: { width: 1, height: 38, backgroundColor: "#50637D" }, gap: { height: 10 },
  input: { height: 52, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 14, paddingHorizontal: 14, fontSize: 14, color: colors.ink, marginBottom: 17 }, messageInput: { height: 135, paddingTop: 14 },
  profile: { backgroundColor: colors.navy, borderRadius: 22, padding: 25, alignItems: "center", marginBottom: 17 }, profileAvatar: { width: 68, height: 68, borderRadius: 34, alignItems: "center", justifyContent: "center", backgroundColor: colors.gold, marginBottom: 10 }, profileInitials: { color: colors.navy, fontSize: 21, fontWeight: "900" }, profileName: { color: "#FFFFFF", fontSize: 18, fontWeight: "900" }, profileRole: { color: "#D1DBE8", fontSize: 12, marginTop: 4 }, profileItem: { backgroundColor: "#FFFFFF", borderRadius: 16, padding: 14, borderWidth: 1, borderColor: colors.border, marginBottom: 10, flexDirection: "row", alignItems: "center", gap: 11 }, profileItemTitle: { color: colors.ink, fontSize: 14, fontWeight: "900" },
  bottom: { height: 70, backgroundColor: "#FFFFFF", borderTopWidth: 1, borderTopColor: colors.border, flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 38, alignItems: "center" }, navItem: { minWidth: 55, alignItems: "center", gap: 3 }, navText: { color: colors.muted, fontSize: 10, fontWeight: "800" },
  historyCard: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 18, padding: 15 }, historyHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }, historyLegend: { color: colors.green, fontSize: 9, fontWeight: "900", letterSpacing: 0.8, marginTop: 3 }, chart: { height: 142, flexDirection: "row", alignItems: "flex-end", justifyContent: "space-around", paddingTop: 18 }, chartColumn: { flex: 1, alignItems: "center", height: "100%" }, chartTrack: { width: 18, height: 102, backgroundColor: "#EEF2F6", borderRadius: 10, justifyContent: "flex-end", overflow: "hidden" }, chartBar: { width: "100%", borderRadius: 10 }, chartLabel: { color: colors.muted, fontSize: 10, fontWeight: "800", marginTop: 7 },
  drawerOverlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 20, flexDirection: "row" }, drawerScrim: { flex: 1, backgroundColor: "rgba(11,31,58,0.42)" }, drawer: { width: "83%", maxWidth: 330, backgroundColor: colors.paper, paddingTop: 24, paddingHorizontal: 15, paddingBottom: 20, shadowColor: "#172033", shadowOpacity: 0.2, shadowRadius: 16, elevation: 10 }, drawerHeader: { flexDirection: "row", alignItems: "flex-start", gap: 9, marginBottom: 20 }, drawerProfile: { flex: 1, flexDirection: "row", gap: 10, alignItems: "center", backgroundColor: colors.navy, borderRadius: 16, padding: 12 }, drawerAvatar: { width: 39, height: 39, borderRadius: 13, backgroundColor: colors.gold, alignItems: "center", justifyContent: "center" }, drawerAvatarText: { color: colors.navy, fontSize: 12, fontWeight: "900" }, drawerName: { color: "#FFFFFF", fontSize: 13, fontWeight: "900" }, drawerRole: { color: "#D1DBE8", fontSize: 10, marginTop: 3 }, drawerClose: { width: 35, height: 35, borderRadius: 18, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" }, drawerList: { gap: 6 }, drawerItem: { flexDirection: "row", alignItems: "center", gap: 13, minHeight: 49, paddingHorizontal: 13, borderRadius: 13 }, drawerItemActive: { backgroundColor: colors.navy }, drawerItemText: { color: colors.navy, fontSize: 14, fontWeight: "900" }, drawerItemTextActive: { color: "#FFFFFF" }, drawerFooter: { position: "absolute", left: 15, right: 15, bottom: 24, flexDirection: "row", gap: 7, alignItems: "center" }, drawerFooterText: { color: colors.muted, fontSize: 10 },
  catalogCard: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 16, flexDirection: "row", gap: 11, padding: 13, marginBottom: 10 }, catalogCode: { minWidth: 58, height: 34, borderRadius: 9, alignItems: "center", justifyContent: "center" }, catalogCodeText: { color: colors.navy, fontSize: 11, fontWeight: "900" }, managePrompt: { marginTop: 11, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, padding: 14, borderRadius: 17 },
  catalogActions: { gap: 7, justifyContent: "center" }, catalogAction: { width: 34, height: 34, borderRadius: 10, backgroundColor: "#EAF0F8", alignItems: "center", justifyContent: "center" }, deleteAction: { backgroundColor: "#FCE8E6" }, cancelEdit: { alignSelf: "center", marginTop: 11, paddingHorizontal: 14, paddingVertical: 8 }, cancelEditText: { color: colors.maroon, fontSize: 13, fontWeight: "900" },
  dailyReportCard: { marginTop: 20, marginBottom: 12, flexDirection: "row", alignItems: "center", gap: 11, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 16, padding: 14 },
  rangeRow: { flexDirection: "row", gap: 10, marginBottom: 14 }, rangeLabel: { color: colors.muted, fontSize: 11, fontWeight: "900", marginBottom: 5 }, rangeInput: { height: 44, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 11, color: colors.ink, fontSize: 13, fontWeight: "800" }, rangeStatus: { color: colors.muted, fontSize: 11, fontWeight: "800", marginTop: 6 },
  selectorOptions: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 13, marginTop: -12, marginBottom: 17, overflow: "hidden" }, selectorOption: { minHeight: 44, paddingHorizontal: 13, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: 1, borderBottomColor: colors.border }, selectorOptionActive: { backgroundColor: colors.navy }, selectorOptionText: { color: colors.ink, fontSize: 13, fontWeight: "800" }, selectorOptionTextActive: { color: "#FFFFFF" },
  authScroll: { flexGrow: 1, backgroundColor: colors.paper, paddingHorizontal: 22, paddingTop: 16, paddingBottom: 28, justifyContent: "center" }, authScreen: { flex: 1, backgroundColor: colors.paper, padding: 22, justifyContent: "center" }, authBack: { alignSelf: "flex-start", width: 42, height: 42, borderRadius: 21, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", marginBottom: 6, zIndex: 10 }, authMark: { alignSelf: "center", width: 68, height: 68, borderRadius: 22, backgroundColor: colors.navy, alignItems: "center", justifyContent: "center", marginBottom: 18 }, authCollegeLogo: { alignSelf: "center", width: 76, height: 76, marginBottom: 10 }, authTitle: { color: colors.ink, fontSize: 25, fontWeight: "900", textAlign: "center" }, authDetail: { color: colors.muted, fontSize: 13, lineHeight: 19, textAlign: "center", marginTop: 6, marginBottom: 14 }, authCard: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, borderRadius: 20, padding: 16 }, authLink: { alignSelf: "center", paddingTop: 12, paddingBottom: 4 }, authLinkText: { color: colors.maroon, fontSize: 13, fontWeight: "900" },
  setupLabel: { color: colors.muted, textAlign: "center", fontSize: 11, fontWeight: "900", letterSpacing: 0.5 }, deviceTagCard: { marginTop: 8, backgroundColor: colors.navy, borderRadius: 16, minHeight: 62, alignItems: "center", justifyContent: "center", gap: 7, flexDirection: "row", paddingHorizontal: 14 }, deviceTagText: { color: "#FFFFFF", fontSize: 19, fontWeight: "900", letterSpacing: 1.2 }, setupCopy: { color: colors.muted, fontSize: 12.5, lineHeight: 18, textAlign: "center", marginTop: 12 }, setupNotice: { marginTop: 12, marginBottom: 12, padding: 11, flexDirection: "row", gap: 9, borderRadius: 13, backgroundColor: "#EAF0F8" }, setupNoticeText: { flex: 1, color: colors.navy, fontSize: 11.5, lineHeight: 16.5, fontWeight: "700" },
  deviceReminder: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#FFF7E7", borderWidth: 1, borderColor: "#E8C274", borderRadius: 17, padding: 14, marginBottom: 13 }, troubleshootCard: { flexDirection: "row", alignItems: "flex-start", gap: 11, backgroundColor: "#FFFFFF", borderRadius: 17, borderWidth: 1, borderColor: colors.border, padding: 14 }, deviceTagInline: { color: colors.navy, fontSize: 16, fontWeight: "900", letterSpacing: 0.8, marginTop: 4 },
  verificationBadge: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, marginBottom: 12 }, verificationText: { fontSize: 12, fontWeight: "900" },
  welcomeBrandBlock: { alignItems: "center" }, crestAnimation: { alignItems: "center", justifyContent: "center", marginBottom: 12 }, crestImage: { width: "100%", height: "100%" }, brandedLoader: { alignItems: "center", justifyContent: "center", gap: 10, padding: 22 }, brandedLoaderCompact: { flexDirection: "row", padding: 12 }, brandedLoaderText: { color: colors.navy, fontSize: 13, fontWeight: "900", textAlign: "center" }, brandedLoaderTextCompact: { textAlign: "left" }, authLoadingOverlay: { position: "absolute", inset: 0, backgroundColor: "rgba(248,246,241,0.95)", alignItems: "center", justifyContent: "center" },
});
