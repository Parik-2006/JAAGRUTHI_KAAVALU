// Copy to secrets.h (git-ignored) and fill in. Never commit secrets.h.
#pragma once
#define WIFI_SSID "your-wifi"
#define WIFI_PASSWORD "your-wifi-password"
// Local dev server on your LAN (plain http) or the deployed HTTPS origin, no trailing slash.
#define API_BASE "http://192.168.1.10:3000"
// From the engineering console (Devices > Provision) or `npm run db:seed`. Shown once.
#define DEVICE_ID "00000000-0000-0000-0000-000000000000"
#define DEVICE_SECRET "paste-the-device-secret"
// PEM root certificate for the HTTPS host. Empty = no verification (development only).
static const char ROOT_CA_PEM[] = "";
