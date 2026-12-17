# SRCW Final-Year Project Monitoring Portal — Frontend

Standalone browser application built with Vite, TypeScript, and the Firebase Web SDK (`Auth` + `Cloud Firestore`).

## Prerequisites

- Node.js 20+
- Running Backend API instance (`../BACKEND`) for authenticated PDF generation and Excel/CSV import template downloads

## Setup & Commands

```bash
npm install
cp .env.example .env
```

Edit `.env` and set `VITE_API_BASE_URL` to your Backend API URL (for example `http://localhost:3000` locally or `https://your-backend-domain` in production).

### Local Development

```bash
npm run dev
```

Starts Vite on `http://localhost:5173` (proxying `/api/*` to `http://localhost:3000` if `VITE_API_BASE_URL` is unset).

### Type-Check & Production Build

```bash
npm run typecheck
npm run build
```

Production static assets are emitted to `dist/client/`.

## Firebase Configuration

- Public client configuration is read from `firebase-applet-config.json` (project `gen-lang-client-0716138489`, database `ai-studio-srcwprojectmanag-682349c6-9af1-455d-a6f3-83563c1165ce`).
- Ensure your deployed Frontend origin is added to **Firebase Console → Authentication → Settings → Authorized domains** so Google Sign-In works in production.
