# SRCW Final-Year Project Monitoring Portal — Deployment Guide

This package contains the cleanly separated **Frontend** (`FRONTEND/`) and **Backend** (`BACKEND/`) applications for the **SRCW Final-Year Project Monitoring Portal**, configured to preserve your existing Firebase project and Cloud Firestore database without resetting or modifying any stored data.

## Package Structure

```text
SRCW_DEPLOYMENT_PACKAGE/
├── FRONTEND/               # Vite + TypeScript + Firebase Web SDK SPA
│   ├── firebase-applet-config.json
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── .env.example
│   ├── public/
│   └── web/
│       ├── index.html
│       ├── styles.css
│       └── src/
├── BACKEND/                # Express API, A4 PDF Generator & Firestore Rules
│   ├── firebase-applet-config.json
│   ├── firebase-blueprint.json
│   ├── firestore.rules
│   ├── security_spec.md
│   ├── eslint.config.js
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env.example
│   ├── server.ts
│   └── src/
│       └── pdfService.ts
└── DEPLOYMENT_GUIDE.md
```

## Firebase Project Details (Preserved)

- **Firebase Project ID**: `gen-lang-client-0716138489`
- **Firestore Database ID**: `ai-studio-srcwprojectmanag-682349c6-9af1-455d-a6f3-83563c1165ce`
- **Authentication**: Google Sign-In (`GoogleAuthProvider`)

> **Important Security Note**: Do not commit `.env` files, real service-account credentials, or private keys to source control. No private service-account key is required by this Backend because Firebase ID tokens are verified via Google's public JWKS endpoint.

---

## 1. Prerequisites

- **Node.js** 20.x or newer (`node -v`) and **npm** 10+
- **Firebase CLI** (optional, only needed if deploying updated `firestore.rules` or hosting on Firebase Hosting): `npm install -g firebase-tools`

---

## 2. Running Locally (Separated Frontend + Backend)

### Step A — Start the Backend (`BACKEND/`)

```bash
cd BACKEND
npm install
cp .env.example .env
# Ensure .env contains:
# PORT=3000
# NODE_ENV=development
# CORS_ORIGIN=http://localhost:5173
npm run dev
```

Verify backend health:
- Open or curl `http://localhost:3000/api/health` → should return `{"ok":true,"projectId":"gen-lang-client-0716138489",...}`.

### Step B — Start the Frontend (`FRONTEND/`)

Open a second terminal:

```bash
cd FRONTEND
npm install
cp .env.example .env
# Ensure .env contains:
# VITE_API_BASE_URL=http://localhost:3000
npm run dev
```

Open `http://localhost:5173` in your browser and sign in with Google.

---

## 3. Production Build & Deployment

### Step 1 — Deploy Backend (`BACKEND/`)

Build and run on any Node.js hosting platform (Cloud Run, Render, Railway, VPS, PM2, etc.):

```bash
cd BACKEND
npm install
npm run lint
npm run build
```

Set environment variables on your Backend host:
- `PORT=3000` (or platform-assigned port)
- `NODE_ENV=production`
- `CORS_ORIGIN=https://<your-frontend-domain>` (comma-separated if multiple origins are needed)

Start command:
```bash
npm start
```

### Step 2 — Build & Deploy Frontend (`FRONTEND/`)

Set `VITE_API_BASE_URL` **before** running `npm run build` so Vite embeds the Backend API URL into the client bundle:

```bash
cd FRONTEND
npm install
VITE_API_BASE_URL=https://<your-backend-domain> npm run build
```

Deploy the generated `FRONTEND/dist/client/` folder to any static/SPA host (Firebase Hosting, Vercel, Netlify, Cloudflare Pages, Nginx, etc.) with SPA fallback rewrites to `index.html`.

### Step 3 — Authorize Production Domain in Firebase Authentication

1. Open the [Firebase Console](https://console.firebase.google.com/) for project `gen-lang-client-0716138489`.
2. Go to **Authentication → Settings → Authorized domains**.
3. Add your deployed Frontend domain (for example `portal.srcw.example.com`).
4. Never delete or replace your Firestore database; existing collections (`users`, `students`, `faculty`, `projects`, `progress_updates`, `reviews`, `milestone_submissions`, `department_reports`, etc.) remain intact.

### Step 4 — (Optional) Deploy Firestore Rules

If you ever update `BACKEND/firestore.rules`:

```bash
cd BACKEND
npm run lint
firebase deploy --only firestore:rules --project gen-lang-client-0716138489
```

---

## 4. Verifying End-to-End Integration After Deployment

1. Open the Frontend URL and sign in with an existing **HoD**, **Faculty**, **Student**, or **Administrator** Google account.
2. Confirm `GET https://<backend-domain>/api/health` returns `200 OK`.
3. As **HoD**, open **Department Progress Report**:
   - Click **Inspect Report** to confirm live Firestore topic approval (`Approved`, `Submitted`, `Revision Required`, `Draft`, `Not Submitted`), milestone counts, and faculty metrics.
   - Click **Download PDF** and verify the downloaded A4 PDF matches the live counts.
   - Click **Generate Department Progress Report** to save an immutable snapshot in Firestore and download the generated PDF.
4. As **Faculty Guide** or **HoD**, open any student dossier → **Review & Remarks** → **Generate Review PDF** to verify individual student A4 PDF generation.
5. As **Administrator**, test **Bulk Import → Download Official Import Templates (.xlsx / .csv)**.
