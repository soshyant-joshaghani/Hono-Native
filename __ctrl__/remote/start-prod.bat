@echo off
setlocal
cd /d "%~dp0..\.."
if not exist .env copy /Y .env.example .env >nul 2>&1
if not exist letsencrypt mkdir letsencrypt
if not exist letsencrypt\acme.json type nul > letsencrypt\acme.json
docker network inspect traefik-public >nul 2>&1 || docker network create traefik-public
rem Adminer runs only on demand (compose profile `admin`): remove one left running by an earlier deploy.
docker compose --profile admin rm --stop --force adminer >nul 2>&1
docker compose up -d --build
if errorlevel 1 exit /b 1
echo.
echo hono-native production stack started.
echo DOMAIN and ACME_EMAIL come from .env; point DNS there. Database dumps land in .\backups.
endlocal
