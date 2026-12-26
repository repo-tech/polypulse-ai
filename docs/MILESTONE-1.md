# Milestone 1

## Start infrastructure from Windows PowerShell

```powershell
Set-Location C:\Himanshu-Data\polypulse-ai
wsl docker compose up -d
wsl docker compose ps
```

PostgreSQL, Redis, and Jaeger bind to all host interfaces. From Windows:

- Redis: `127.0.0.1:6380` when port `6379` is occupied; otherwise use `127.0.0.1:6379`
- PostgreSQL: `127.0.0.1:5432`
  - database: `polypulse`
  - user: `polypulse`
  - password: `polypulse`
- Jaeger UI: `http://localhost:16686`
- OTLP HTTP: `http://127.0.0.1:4318`

Verify connectivity:

```powershell
Test-NetConnection 127.0.0.1 -Port 6379
Test-NetConnection 127.0.0.1 -Port 5432
Invoke-WebRequest http://localhost:16686 -UseBasicParsing
wsl docker compose logs --tail=100
```

If WSL2 localhost forwarding is disabled or Windows cannot reach `127.0.0.1`, use the WSL2 address:

```powershell
wsl hostname -I
```

Then connect to the first address printed, for example `192.168.x.x:6379`, `192.168.x.x:5432`, or `http://192.168.x.x:16686`. This fallback does not require changing `docker-compose.yml`.

## Build and run the Rust analyzer

Inside WSL:

```bash
cd /mnt/c/Himanshu-Data/polypulse-ai/apps/rust-analyzer
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"
cargo build --release
printf 'const API_KEY = "sk-demo-key-12345678";\nfor (const x of xs) { for (const y of ys) { eval(y); } }\n' | ./target/release/rust-analyzer
```

For a native Windows build, open a Developer PowerShell for Visual Studio and run:

```powershell
Set-Location C:\Himanshu-Data\polypulse-ai\apps\rust-analyzer
rustup default stable-msvc
cargo build --release
@'
const API_KEY = "sk-demo-key-12345678";
for (const x of xs) {
  for (const y of ys) {
    eval(y);
  }
}
'@ | .\target\release\rust-analyzer.exe
```
