# Padel Dash & Multi-Sport Arena — Maidan-Style TypeScript Frontend

Next.js (App Router) + TypeScript + Tailwind CSS frontend built for the CS 341 Database Systems project, wired directly to the Express & PostgreSQL backend (`http://127.0.0.1:3001`).

## 1. Folder Placement
Extract this `frontend/` folder directly into the root of your repository so your repo layout looks like:

```text
padel-dash-repo/
├── migrations/
├── scripts/
├── src/               # Express + PostgreSQL backend (port 3001)
├── test/
├── schema.sql
├── seed.sql
├── submission.sql
├── package.json
└── frontend/          # <-- Extracted Next.js TypeScript frontend (port 3000)
```

## 2. Run Locally in VS Code
1. **Terminal 1 (Backend on port 3001):**
   ```bash
   npm start
   ```
2. **Terminal 2 (Frontend on port 3000):**
   ```bash
   cd frontend
   cp .env.example .env.local
   npm install
   npm run dev
   ```
3. Open **http://localhost:3000** for the Customer App and **http://localhost:3000/staff** for the FrontDesk Operations Portal.

## 3. Deploy to Vercel
1. Host PostgreSQL on **Neon** or **Supabase** and run `submission.sql` + `seed.sql`.
2. Deploy the root Express backend to **Render** or **Railway** with `DATABASE_URL` configured.
3. Import this GitHub repository into **Vercel**, set **Root Directory** to `frontend`, and add the Environment Variable:
   - `BACKEND_URL` = `https://your-backend-service.onrender.com`
