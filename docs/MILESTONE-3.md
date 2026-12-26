# Milestone 3

## Start the API and infrastructure

In a Windows PowerShell window:

```powershell
Set-Location C:\Himanshu-Data\polypulse-ai
wsl docker compose up -d
```

In a second PowerShell window, start the API gateway:

```powershell
Set-Location C:\Himanshu-Data\polypulse-ai\apps\api-gateway
npm install
npm run build
npm start
```

Ensure `apps/api-gateway/.env` has the reachable Redis host and port. This workspace's local `.env` and Compose setup use `127.0.0.1:6380` because another process occupies `6379`; `.env.example` retains `6379` as the default.

## Start the web app

In a third PowerShell window:

```powershell
Set-Location C:\Himanshu-Data\polypulse-ai\apps\web
Copy-Item .env.example .env.local
npm install
npm run dev
```

Open `http://localhost:3000`. The browser calls the gateway at `NEXT_PUBLIC_API_URL=http://localhost:4000`. The API allows the `http://localhost:3000` CORS origin.

## Verify the flow

Select one of the sample presets and click **Run PolyPulse Audit**. The dashboard submits an audit and polls its job every 500 ms, showing queued, Rust scan, AI review, and completion progress. Completed jobs display analyzer-reported Rust duration, measured LLM duration, complexity, estimated token savings, findings, and a copyable auto-fix.

Open Jaeger from the dashboard header or visit `http://localhost:16686` to inspect gateway traces.

Production frontend build check:

```powershell
npm run build
```
