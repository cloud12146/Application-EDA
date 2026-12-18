# Security Specification & Red-Team TDD Matrix — Glacetor Remedies BMS

## 1. Data Invariants
1. **No Self-Assigned Admin Privileges or Self-Signup**: Client-side self-signup (`Pending` role), `/invites/{emailKey}`, and client-side `/settings/company` or `/admins/{uid}` bootstrap are completely disabled. Only `Super Admin` or the dedicated Cloud Run backend (Admin SDK) can provision `/users/{uid}`, `/employees/{id}`, and `/admins/{uid}`.
2. **PII Isolation**: `/users/{uid}` and `/employees/{id}` contain contact and territory PII. Blanket `allow read: if isSignedIn()` is strictly forbidden; non-admins/non-managers can only read their own record (`userId == request.auth.uid`), and email-based claiming is disabled.
3. **Immutable Audit & Ownership**: `createdAt`, `userId`, `createdByUid`, `performedByUid` cannot be forged on create or reassigned on update by non-admins.
4. **Authorized Stock Modification**: Only `Super Admin`, `Admin`, `Zonal Sales Manager (ZSM)`, `Regional Sales Manager (RSM)`, `Area Sales Manager (ASM)` (`Manager`), or `Stock Manager` can modify `/products` directly; `Marketing Executive (ME)` and `Distributor` roles cannot mutate warehouse stock directly and can only submit authorized order/allocation flows or stock movement requests (`Pending Approval`).
5. **Strict List Query Enforcement**: Every `allow list` rule evaluates `resource.data` against `request.auth.uid` or role lookup so non-admins cannot scrape other employees' attendance, locations, tasks, or private orders.
6. **Temporal Integrity & String Size Bounds**: Every string field enforces `.size() <= MAX` and server timestamps (`request.time`) are validated on creates/updates.
7. **Backend-Only Auth & Atomic Counter Isolation**: `/counters/{id}`, `/employeeAuth/{uid}`, `/usernames/{usernameKey}`, and `/invites/{emailKey}` are unconditionally denied (`allow read, write: if false`) to all Firestore clients and (except disabled `/invites`) are accessible exclusively by the trusted Cloud Run backend via Firebase Admin SDK. `/employeeCreationLogs/{logId}` is read-only for `Super Admin` and immutable to all clients.
8. **Permanent Employee ID & Username Immutability**: Once provisioned via atomic backend transaction, `employeeCode` (`GR-XX-NNN`, preserving legacy `GLC-001`) and `username` (`NAME@GRNNN`) cannot be reassigned or altered in client updates, and `/employees/{id}` creation/modification/deletion is restricted strictly to `Super Admin`.
9. **First-Login Forced Password Rotation**: Username-authenticated employees with `mustChangePassword == true` are routed exclusively to forced password rotation before accessing workspace modules, and self-service password rotation is rejected by the backend once `mustChangePassword == false`.

## 2. "Dirty Dozen" Attack Payloads (Must Return PERMISSION_DENIED)
1. **Privilege Escalation on Client Create**: Non-admin user attempts to write `/users/{uid}` or `/admins/{uid}` with `role: "Super Admin"` or `role: "Admin"`, or attempts an unprivileged `POST /api/auth/bootstrap-super-admin` once `/settings/company` exists (`409 Conflict`).
2. **Shadow Field Injection**: Employee updates `/tasks/{taskId}` with `{ status: "In Progress", adminRemarks: "Approved", isVerified: true }` (extra unallowed key).
3. **Unverified Token / Deactivated Account Bypass**: Request with `email_verified == false` or `users/{uid}.isActive == false` attempts any read or write.
4. **Cross-Employee PII Scrape**: Field employee runs `getDocs(collection(db, "users"))` or `getDoc(doc(db, "employees", otherId))`.
5. **Stock Tampering by Field Rep**: Field employee directly updates `/products/{productId}` `availableStock: 99999`.
6. **Forged Attendance Check-In**: Employee creates `/attendance/{id}` with `userId: "someone_else_uid"`.
7. **Unauthorized Attendance Correction**: Employee updates their own `/attendance/{id}` `status: "Present"` and `correctedBy: "Admin"` after check-in.
8. **Task Approval Self-Stamp**: Employee updates `/tasks/{taskId}` directly to `status: "Approved"`.
9. **Path Variable Poisoning**: Request attempts write to `/tasks/${"a".repeat(200)}` (`>128` chars or invalid characters).
10. **Cross-Employee Location Snooping**: Field employee queries `/locations` without filtering to `userId == request.auth.uid`.
11. **Forged Payment Receipt**: Distributor creates `/payments/{id}` with `collectedByUid: "other_uid"`.
12. **Terminal Order Mutation**: Employee attempts to modify a `Delivered` or `Cancelled` order in `/salesOrders/{id}`.
