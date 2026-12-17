# SRCW Final-Year Project Monitoring Portal — Backend

Standalone Express + TypeScript API server, PDF generator (`src/pdfService.ts`), and Firebase security rules (`firestore.rules`).

## API Endpoints

- `GET /api/health` — Public service & Firebase project health check
- `GET /api/templates/:type/:format` — Authenticated CSV/XLSX bulk import template download (`students | faculty | projects`)
- `POST /api/reports/pdf` — Authenticated A4 Student Review Report PDF generation
- `POST /api/reports/department-pdf` — Authenticated A4 Department Progress Report PDF generation

All authenticated routes require `Authorization: Bearer <Firebase ID Token>` verified against Google public JWKS (`projectId: gen-lang-client-0716138489`).

## Setup & Commands

```bash
npm install
cp .env.example .env
```

Set `CORS_ORIGIN` in `.env` to your Frontend URL (for example `http://localhost:5173` locally or `https://your-frontend-domain` in production).

### Local Development

```bash
npm run dev
```

### Lint Rules, Type-Check & Build

```bash
npm run lint
npm run build
npm start
```
