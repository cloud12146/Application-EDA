import React, { useEffect, useState } from 'react';
import { signInWithCustomToken, signOut, User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  Server,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { auth, db, isFirebaseConfigured } from '../lib/firebase';
import {
  getAuthApiBaseUrl,
  setCustomAuthApiBaseUrl,
} from '../lib/apiClient';
import {
  bootstrapSuperAdmin,
  loginEmployeeWithUsername,
  submitFirstLoginPasswordChange,
} from '../lib/employeeAuthApi';
import {
  checkBiometricSupport,
  clearDeviceBiometricBinding,
  getDeviceBiometricBinding,
  LocalBiometricBinding,
  setSessionLockFlag,
  touchBiometricLastUsed,
  verifyDeviceBiometrics,
} from '../lib/biometrics';
import { logActivity } from '../lib/erpActions';
import { getRoleDisplayLabel } from '../lib/roles';
import { UserAccount } from '../types/erp';
import { BrandLoader, BrandMark, BrandWordmark } from './BrandMark';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthPortalProps {
  firebaseUser: User | null;
  currentUser?: UserAccount | null;
  needsFirstAdminSetup: boolean;
  bootstrapSetupSecretRequired?: boolean;
  bootstrapConfigured?: boolean;
  accountDeactivated: boolean;
  unauthorizedAccount?: boolean;
  forcePasswordChange?: boolean;
  biometricLocked?: boolean;
  onBootstrapComplete: () => void;
  onPasswordChangeComplete?: () => void;
  onBiometricUnlock?: () => void;
}

export const AuthPortal: React.FC<AuthPortalProps> = ({
  firebaseUser,
  currentUser,
  needsFirstAdminSetup,
  bootstrapSetupSecretRequired = true,
  bootstrapConfigured = true,
  accountDeactivated,
  unauthorizedAccount = false,
  forcePasswordChange = false,
  biometricLocked = false,
  onBootstrapComplete,
  onPasswordChangeComplete,
  onBiometricUnlock,
}) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [currentTempPassword, setCurrentTempPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  // Optional backend URL configurator (useful when hosting frontend & Cloud Run separately)
  const [showBackendConfig, setShowBackendConfig] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(() => getAuthApiBaseUrl());

  // Biometric WebAuthn state (active-session lock only)
  const [biometricPlatformLabel, setBiometricPlatformLabel] = useState('');
  const [localBinding, setLocalBinding] = useState<LocalBiometricBinding | null>(() =>
    getDeviceBiometricBinding()
  );

  useEffect(() => {
    checkBiometricSupport().then((res) => {
      setBiometricPlatformLabel(res.platformLabel);
    });
    setLocalBinding(getDeviceBiometricBinding());
  }, [firebaseUser, biometricLocked]);

  // First-time Super Admin bootstrap state (server-side Admin SDK)
  const [adminName, setAdminName] = useState('');
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [setupSecret, setSetupSecret] = useState('');
  const [officeLat, setOfficeLat] = useState('19.0760');
  const [officeLng, setOfficeLng] = useState('72.8777');
  const [officeRadius, setOfficeRadius] = useState('500');

  if (!isFirebaseConfigured) {
    return (
      <div className="min-h-screen bg-[#F4F7FA] flex items-center justify-center p-4">
        <div className="max-w-xl w-full bg-white border border-slate-200 rounded-2xl p-8 shadow-sm">
          <div className="flex items-center justify-between gap-4 mb-5 pb-4 border-b border-slate-100">
            <BrandWordmark heightClass="h-10" />
            <span className="text-xs font-mono text-slate-500">Setup Required</span>
          </div>
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm mb-4">
            Firebase credentials are not yet configured in{' '}
            <code className="font-mono text-xs bg-amber-100 px-1.5 py-0.5 rounded">
              firebase-applet-config.json
            </code>
            . Configure your Firebase project before authenticating.
          </div>
          <ol className="text-sm text-slate-600 space-y-2 list-decimal list-inside">
            <li>Configure Cloud Firestore and Firebase Authentication in your project.</li>
            <li>Deploy the dedicated Cloud Run employee auth backend (<code className="font-mono text-xs">backend/</code>).</li>
            <li>Deploy <code className="font-mono text-xs">firestore.rules</code> to enforce production RBAC.</li>
          </ol>
        </div>
      </div>
    );
  }

  const handleSaveBackendEndpoint = () => {
    setCustomAuthApiBaseUrl(backendUrlInput);
    setErrorMsg('');
    setInfoMsg(
      backendUrlInput.trim()
        ? `Auth Backend URL set to ${backendUrlInput.trim()}.`
        : 'Cleared Auth Backend URL override.'
    );
    setShowBackendConfig(false);
    onBootstrapComplete();
  };

  const handleUnlockSessionWithBiometrics = async () => {
    if (!currentUser || !localBinding) return;
    setErrorMsg('');
    setInfoMsg('');
    setLoading(true);
    try {
      const result = await verifyDeviceBiometrics(localBinding.credentialId);
      const credSnap = await getDoc(doc(db, 'biometricCredentials', result.credentialId));
      if (!credSnap.exists() || credSnap.data()?.isActive !== true) {
        clearDeviceBiometricBinding();
        setLocalBinding(null);
        throw new Error(
          'This device biometric passkey was revoked. Sign in again with your Company Username and Password.'
        );
      }
      await touchBiometricLastUsed(result.credentialId);
      setSessionLockFlag(false);
      await logActivity({
        userId: currentUser.uid,
        employeeName: currentUser.displayName,
        action: 'Biometric Unlock',
        entityType: 'biometricCredentials',
        entityId: result.credentialId,
        details: `Unlocked workspace session with ${localBinding.deviceLabel || biometricPlatformLabel}`,
      });
      onBiometricUnlock?.();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Biometric verification failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleUsernameLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    if (!username.trim() || !password) {
      setErrorMsg('Enter your Company Username (e.g. MANISH@GR001) and password.');
      return;
    }
    setLoading(true);
    try {
      const res = await loginEmployeeWithUsername(username.trim(), password);
      await signInWithCustomToken(auth, res.customToken);
      setPassword('');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Authentication failed. Check your username and password.');
    } finally {
      setLoading(false);
    }
  };

  const handleFirstPasswordChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setErrorMsg('');
    setInfoMsg('');
    if (!currentTempPassword || !newPassword || !confirmNewPassword) {
      setErrorMsg('Complete all password fields to activate your account.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    setLoading(true);
    try {
      const idToken = await firebaseUser.getIdToken();
      await submitFirstLoginPasswordChange(idToken, currentTempPassword, newPassword);
      await firebaseUser.getIdToken(true);
      setCurrentTempPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      onPasswordChangeComplete?.();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to update password.');
    } finally {
      setLoading(false);
    }
  };

  const handleSuperAdminBootstrapSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');

    if (adminName.trim().length < 2) {
      setErrorMsg('Enter the Super Admin full name (at least 2 characters).');
      return;
    }
    if (!adminPassword || adminPassword !== adminConfirmPassword) {
      setErrorMsg('Password and confirmation do not match.');
      return;
    }
    if (!bootstrapConfigured) {
      setErrorMsg(
        'Super Admin bootstrap is disabled on the backend because BOOTSTRAP_SETUP_SECRET is not configured.'
      );
      return;
    }
    if ((bootstrapSetupSecretRequired || true) && !setupSecret.trim()) {
      setErrorMsg('Bootstrap setup secret is required to initialize the Super Admin account.');
      return;
    }

    setLoading(true);
    try {
      const res = await bootstrapSuperAdmin({
        fullName: adminName.trim(),
        ...(adminUsername.trim() ? { username: adminUsername.trim().toUpperCase() } : {}),
        password: adminPassword,
        officeLat: Number(officeLat) || 19.076,
        officeLng: Number(officeLng) || 72.8777,
        officeRadiusM: Math.max(50, Number(officeRadius) || 500),
        setupSecret: setupSecret.trim(),
      });
      await signInWithCustomToken(auth, res.customToken);
      setAdminPassword('');
      setAdminConfirmPassword('');
      setSetupSecret('');
      onBootstrapComplete();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to complete Super Admin bootstrap.');
    } finally {
      setLoading(false);
    }
  };

  if (needsFirstAdminSetup && !firebaseUser) {
    return (
      <div className="min-h-screen bg-[#F4F7FA] flex items-center justify-center p-4">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-6 md:p-8 shadow-sm">
          <div className="flex items-center justify-between mb-5 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <BrandMark size={40} />
              <div>
                <h1 className="text-lg font-bold text-[#0F2744]">
                  Production Super Admin Setup
                </h1>
                <p className="text-xs text-slate-500">
                  Glacetor Remedies Pvt. Ltd. · One-Time Secure Bootstrap
                </p>
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs leading-relaxed mb-5">
            No Super Admin account exists yet. Create the first executive Super Admin credentials below. This provisions executive ID <strong className="font-semibold">GLC-001</strong> with a <strong className="font-semibold">NAME@GR000</strong> login username on the backend and permanently locks bootstrap while preserving <strong className="font-semibold">GR-MS-001</strong> and <strong className="font-semibold">GR-DK-002</strong>.
          </div>

          {!bootstrapConfigured && (
            <div className="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Backend bootstrap is locked (fail-closed): set <code className="font-mono font-semibold">BOOTSTRAP_SETUP_SECRET</code> on the Cloud Run Auth Backend before initializing Super Admin.
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleSuperAdminBootstrapSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Super Admin Full Name
              </label>
              <input
                type="text"
                required
                value={adminName}
                onChange={(e) => setAdminName(e.target.value)}
                placeholder="e.g. Rajesh Sharma"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Company Username (Optional — Blank auto-assigns NAME@GR000)
              </label>
              <input
                type="text"
                autoCapitalize="characters"
                value={adminUsername}
                onChange={(e) => setAdminUsername(e.target.value.toUpperCase())}
                placeholder="AUTO (e.g. RAJESH@GR000)"
                className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Super Admin Password
                </label>
                <input
                  type="password"
                  required
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="Min 8 chars (A-Z, a-z, 0-9, symbol)"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Confirm Password
                </label>
                <input
                  type="password"
                  required
                  value={adminConfirmPassword}
                  onChange={(e) => setAdminConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Bootstrap Setup Secret (Required)
              </label>
              <input
                type="password"
                required
                value={setupSecret}
                onChange={(e) => setSetupSecret(e.target.value)}
                placeholder="Enter BOOTSTRAP_SETUP_SECRET"
                className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  HQ Latitude
                </label>
                <input
                  type="number"
                  step="any"
                  required
                  value={officeLat}
                  onChange={(e) => setOfficeLat(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  HQ Longitude
                </label>
                <input
                  type="number"
                  step="any"
                  required
                  value={officeLng}
                  onChange={(e) => setOfficeLng(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Geofence (m)
                </label>
                <input
                  type="number"
                  min={50}
                  required
                  value={officeRadius}
                  onChange={(e) => setOfficeRadius(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || !bootstrapConfigured}
              className="w-full py-3 text-sm font-semibold text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {loading ? (
                <BrandLoader inline size={18} />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
              {loading ? 'Provisioning Super Admin...' : 'Initialize Company & Create Super Admin'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (firebaseUser && currentUser && biometricLocked && localBinding && localBinding.userId === currentUser.uid) {
    return (
      <div className="min-h-screen bg-[#F4F7FA] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 md:p-8 shadow-sm text-center space-y-5">
          <div className="flex flex-col items-center gap-2.5">
            <BrandWordmark heightClass="h-9" />
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-base font-bold text-[#0F2744]">
              {currentUser.displayName}
            </div>
            <div className="text-xs text-slate-600 mt-0.5">
              {currentUser.designation &&
              currentUser.designation !== getRoleDisplayLabel(currentUser.role)
                ? `${currentUser.designation} · ${getRoleDisplayLabel(currentUser.role)}`
                : getRoleDisplayLabel(currentUser.role)}{' '}
              · <span className="font-mono">{currentUser.username || currentUser.employeeId}</span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              Protected by {localBinding.deviceLabel}
            </div>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2 text-left">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={handleUnlockSessionWithBiometrics}
            className="w-full py-3.5 px-4 text-sm font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-xl transition-colors flex items-center justify-center gap-2.5 min-h-[48px] disabled:opacity-60"
          >
            {loading ? (
              <BrandLoader inline size={20} />
            ) : (
              <Fingerprint className="w-5 h-5" />
            )}
            {loading ? 'Verifying Biometrics...' : 'Unlock with Fingerprint / Face ID'}
          </button>

          <button
            type="button"
            onClick={async () => {
              setSessionLockFlag(false);
              await signOut(auth);
            }}
            className="w-full py-2.5 text-xs font-medium text-slate-600 hover:text-slate-900 flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out &amp; Use Username / Password Instead
          </button>
        </div>
      </div>
    );
  }

  if (firebaseUser && (accountDeactivated || unauthorizedAccount)) {
    return (
      <div className="min-h-screen bg-[#F4F7FA] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 shadow-sm text-center">
          <div className="flex justify-center mb-5">
            <BrandWordmark heightClass="h-9" />
          </div>
          <h1 className="text-lg font-bold text-[#0F2744] mb-2">
            {accountDeactivated ? 'Account Deactivated' : 'Unprovisioned Account'}
          </h1>
          <p className="text-sm text-slate-600 mb-6 leading-relaxed">
            {accountDeactivated ? (
              <>
                Your account (
                <span className="font-mono font-medium">
                  {currentUser?.username || currentUser?.employeeId || firebaseUser.uid}
                </span>
                ) has been deactivated by an administrator. Contact Glacetor Remedies Super Admin for reactivation.
              </>
            ) : (
              <>
                This session does not map to an active provisioned Glacetor Remedies employee record. Sign out and log in with your assigned <span className="font-mono font-medium">NAME@GRNNN</span> Company Username and Password.
              </>
            )}
          </p>
          <button
            type="button"
            onClick={() => signOut(auth)}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg transition-colors"
          >
            <LogOut className="w-4 h-4" />
            Sign Out &amp; Return to Login
          </button>
        </div>
      </div>
    );
  }

  if (firebaseUser && currentUser && forcePasswordChange) {
    return (
      <div className="min-h-screen bg-[#F4F7FA] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 md:p-8 shadow-sm space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2.5">
              <BrandMark size={36} />
              <div>
                <h1 className="text-base font-bold text-[#0F2744]">
                  Password Update Required
                </h1>
                <p className="text-[11px] text-slate-500">
                  {currentUser.displayName} · <span className="font-mono">{currentUser.username || currentUser.employeeId}</span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="text-xs text-slate-500 hover:text-slate-900 flex items-center gap-1"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>

          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs leading-relaxed">
            First-login security enforcement: replace your Super Admin-assigned temporary password before entering your workspace. Use at least 8 characters with uppercase, lowercase, a digit, and a special character.
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleFirstPasswordChangeSubmit} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Temporary Password
              </label>
              <input
                type="password"
                required
                value={currentTempPassword}
                onChange={(e) => setCurrentTempPassword(e.target.value)}
                placeholder="Enter assigned temporary password"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                New Permanent Password
              </label>
              <input
                type="password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min 8 chars (A-Z, a-z, 0-9, symbol)"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Confirm New Password
              </label>
              <input
                type="password"
                required
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="Re-enter new password"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 text-sm font-semibold text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg transition-colors flex items-center justify-center gap-2 min-h-[44px] disabled:opacity-60"
            >
              {loading ? <BrandLoader inline size={18} /> : <KeyRound className="w-4 h-4" />}
              {loading ? 'Updating Password...' : 'Set Password & Enter Workspace'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F7FA] flex flex-col lg:flex-row">
      {/* Left Corporate Context Column */}
      <div className="lg:w-5/12 bg-gradient-to-br from-[#0F2744] via-[#152E52] to-[#1D2856] text-white p-8 lg:p-12 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-[#0B1D33]">
        <div>
          <div className="flex items-center justify-between gap-4 mb-8">
            <BrandWordmark heightClass="h-10 sm:h-11" framed />
            <PWAInstallButton />
          </div>

          <div className="text-xs font-semibold uppercase tracking-widest text-[#35B5C7] mb-3">
            Enterprise Pharmaceutical ERP
          </div>

          <h2 className="text-2xl lg:text-3xl font-bold tracking-tight leading-snug mb-4 [text-wrap:balance]">
            Unified Field Operations, Pharma Supply &amp; Governance
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed max-w-md">
            Production role-based workspace for Glacetor Remedies Pvt. Ltd. executives, sales managers, medical representatives, warehouse staff, and authorized distributors.
          </p>
        </div>

        <div className="mt-10 pt-6 border-t border-white/15 grid grid-cols-2 gap-5 text-xs">
          <div>
            <div className="font-semibold text-white mb-1 flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-[#35B5C7]" />
              Field Force Telemetry
            </div>
            <div className="text-slate-300 leading-relaxed">
              Geofenced attendance, route trails, doctor calls &amp; monthly tour planning
            </div>
          </div>
          <div>
            <div className="font-semibold text-white mb-1 flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-[#35B5C7]" />
              Batch &amp; Ledger Control
            </div>
            <div className="text-slate-300 leading-relaxed">
              Batch expiry tracking, atomic warehouse ledger &amp; GST order invoicing
            </div>
          </div>
        </div>
      </div>

      {/* Right Authentication Form Column */}
      <div className="flex-1 flex items-center justify-center p-6 lg:p-12">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 md:p-8 shadow-sm">
          <div className="mb-6">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2 text-xs font-medium text-[#0E94B4]">
                <Building2 className="w-3.5 h-3.5" />
                <span>Authorized Employee Portal</span>
              </div>
              <BrandMark size={30} surface="transparent" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">
              Sign in with Company Username
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              Exclusive employee credentials (<span className="font-mono">NAME@GRNNN</span>) authenticated via Cloud Run &amp; Firebase Security Rules.
            </p>
          </div>

          {errorMsg && (
            <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {infoMsg && (
            <div className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          <form onSubmit={handleUsernameLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Company Username
              </label>
              <div className="relative">
                <UserCheck className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoCapitalize="characters"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toUpperCase())}
                  placeholder="MANISH@GR001"
                  className="w-full pl-9 pr-3 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter assigned password"
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
                />
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5">
                Credentials are provisioned exclusively by your Super Admin. Forgot your password? Contact your Super Admin for a temporary reset.
              </p>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg transition-colors min-h-[44px] flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {loading && <BrandLoader inline size={18} />}
              <span>{loading ? 'Authenticating...' : 'Sign In'}</span>
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowBackendConfig((v) => !v)}
              className="text-[11px] font-medium text-slate-500 hover:text-[#0F2744] inline-flex items-center gap-1.5"
            >
              <Server className="w-3.5 h-3.5" />
              {showBackendConfig ? 'Hide Auth Backend Endpoint' : 'Configure Auth Backend URL'}
            </button>

            {showBackendConfig && (
              <div className="mt-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <p className="text-[11px] text-slate-600">
                  Cloud Run Auth Backend URL (overrides <code className="font-mono">VITE_AUTH_API_BASE_URL</code> for this browser):
                </p>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={backendUrlInput}
                    onChange={(e) => setBackendUrlInput(e.target.value)}
                    placeholder="https://glacetor-auth-backend-xxxxx-as.a.run.app"
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg bg-white"
                  />
                  <button
                    type="button"
                    onClick={handleSaveBackendEndpoint}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg shrink-0"
                  >
                    Save
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
