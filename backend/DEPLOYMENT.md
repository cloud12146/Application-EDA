# Glacetor Remedies — Dedicated Cloud Run Auth Backend Deployment Guide

This package runs the **Glacetor Remedies Employee Authentication & Atomic ID Service** on a dedicated **Google Cloud Run** service in your own Google Cloud / Firebase project (`ethereal-anthem-x53bd`), isolated from the shared AI Studio preview service account.

---

## 1. Prerequisites & Billing
- Project ID: `ethereal-anthem-x53bd`
- Firestore Database ID: `ai-studio-45292b3d-59bf-4bfa-a83d-af755d677316`
- Cloud Run & Cloud Build require the **Blaze (Pay-as-you-go)** billing plan on `ethereal-anthem-x53bd`.
- **Estimated Monthly Cost (Small/Medium Pharma Field Force)**:
  - **Cloud Run**: First **2,000,000 requests/month**, **180,000 vCPU-seconds**, and **360,000 GiB-seconds** are free. Typical employee login & admin operations (< 50,000 req/month with `min-instances=0`) cost **~$0/month** (minor Cloud Build / Artifact Registry storage cents only if images accumulate).
  - **Firestore**: 50,000 read units and 40,000 write units/day free.
  - **Firebase Auth**: Custom tokens and email/Google accounts up to 50,000 MAU free.

---

## 2. Create Dedicated Service Account & Minimum IAM Roles

Run these commands from your authenticated `gcloud` CLI or Google Cloud Shell (replace region if desired, e.g. `asia-southeast1` matching your Firebase/Cloud Run region):

```bash
export PROJECT_ID="ethereal-anthem-x53bd"
export REGION="asia-southeast1"
export SA_NAME="glacetor-auth-backend"
export SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud config set project "${PROJECT_ID}"

# 1. Enable required Google Cloud APIs
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  iamcredentials.googleapis.com \
  firestore.googleapis.com \
  firebaseauth.googleapis.com

# 2. Create the dedicated project-owned service account (NO JSON keys downloaded)
gcloud iam service-accounts create "${SA_NAME}" \
  --display-name="Glacetor Auth Cloud Run Backend"

# 3. Grant ONLY minimum required IAM roles (never Owner or Editor)
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/datastore.user"

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/firebaseauth.admin"

# 4. Allow the service account to sign Custom Tokens for itself via IAM signBlob (no key files)
gcloud iam service-accounts add-iam-policy-binding "${SA_EMAIL}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/iam.serviceAccountTokenCreator"
```

---

## 3. Deploy Firestore Security Rules

From the repository root (already configured via `firebase.json` and `.firebaserc` for project `ethereal-anthem-x53bd` and Firestore database `ai-studio-45292b3d-59bf-4bfa-a83d-af755d677316`):

```bash
npx firebase login
npx firebase use ethereal-anthem-x53bd
npx firebase deploy --only firestore:rules
```

---

## 4. Deploy Dedicated Cloud Run Service

From the `backend/` directory, create a temporary `env.yaml` (never commit `env.yaml` to Git — it is already ignored by `.gitignore`) so comma-separated `ALLOWED_ORIGINS` are parsed safely without splitting bugs:

```yaml
# backend/env.yaml (do NOT commit)
FIREBASE_PROJECT_ID: "ethereal-anthem-x53bd"
FIRESTORE_DATABASE_ID: "ai-studio-45292b3d-59bf-4bfa-a83d-af755d677316"
ALLOWED_ORIGINS: "https://app.glacetorremedies.co.in,https://ethereal-anthem-x53bd.web.app,https://ethereal-anthem-x53bd.firebaseapp.com,https://localhost,capacitor://localhost"
```

Store `BOOTSTRAP_SETUP_SECRET` in Google Secret Manager (rotate or remove after first-time Super Admin initialization completes):

```bash
cd backend

# Optional: store one-time bootstrap secret securely in Secret Manager
printf '%s' '<REPLACE_WITH_ONE_TIME_SECRET>' | \
  gcloud secrets create glacetor-bootstrap-secret --data-file=-

gcloud run deploy glacetor-auth-backend \
  --source . \
  --region "${REGION}" \
  --platform managed \
  --service-account "${SA_EMAIL}" \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 1 \
  --memory 512Mi \
  --env-vars-file env.yaml \
  --set-secrets "BOOTSTRAP_SETUP_SECRET=glacetor-bootstrap-secret:latest"
```

*(Note on rate limiting: the built-in limiter is in-memory per container instance. Keep `--max-instances 1` for consistent limits, or enable Google Cloud Armor / Redis Memorystore before increasing `--max-instances`.)*

*(Mandatory security gate: `BOOTSTRAP_SETUP_SECRET` is required for `POST /api/auth/bootstrap-super-admin`. If omitted or empty, first-time web bootstrap fails closed with HTTP `503`. Rotate or remove `BOOTSTRAP_SETUP_SECRET` after Super Admin initialization completes.)*

Note the Cloud Run Service URL printed at the end (for example `https://glacetor-auth-backend-xxxxx-as.a.run.app`).

Verify health:
```bash
curl -s https://<YOUR-CLOUD-RUN-URL>/api/health
```

---

## 5. Wire Frontend & Android Build to Dedicated Backend

Set `VITE_AUTH_API_BASE_URL` (or `VITE_API_BASE_URL`) to your Cloud Run Service URL before building the web app or Android APK:

```bash
VITE_AUTH_API_BASE_URL="https://<YOUR-CLOUD-RUN-URL>" npm run build
```

You can also inspect or configure the backend URL in the Super Admin **Company Settings** panel if needed, without hardcoding secrets.

---

## 6. Initialize Super Admin Username & Provision Initial Employees

If migrating an existing Super Admin account (such as legacy `GLC-001`) to Company Username + Password login, or initializing a new Super Admin (`GLC-001` / `NAME@GR000`, preserving `GR-MS-001` & `GR-DK-002`) from CLI before first web login:

```bash
cd backend
npm ci

# Step 1: Safe read-only check of existing Super Admin status
npx tsx scripts/bootstrapOrMigrateSuperAdmin.ts

# Step 2: Attach or bootstrap Super Admin username/password (requires --confirm and BOOTSTRAP_SETUP_SECRET for fresh DB)
BOOTSTRAP_SETUP_SECRET="<StrongOneTimeSecret>" SUPER_ADMIN_FULL_NAME="Company Super Admin" SUPER_ADMIN_PASSWORD="<StrongPassword>" npx tsx scripts/bootstrapOrMigrateSuperAdmin.ts --confirm
```

Then provision initial Marketing Executives (`GR-MS-001` & `GR-DK-002`):

```bash
# Step 1: Safe read-only dry-run & conflict check
npm run seed:employees

# Step 2: Create GR-MS-001 & GR-DK-002 (prints one-time temporary passwords to your terminal ONCE)
npx tsx scripts/seedInitialEmployees.ts --confirm
```

Save the generated temporary passwords securely and share them individually with each employee. Both accounts require changing their temporary password on first login.
