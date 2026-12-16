# PutmanCode telemetry

PutmanCode disables anonymous product usage reporting. The bundled server has no product analytics transport, and inherited PostHog settings cannot enable one. SSH launchers started by PutmanCode also disable usage reporting in compatible upstream runtimes. Independently managed remote servers control their own settings.

## Desktop error reports

Official desktop builds can send error reports to Putman Technologies' own error tracker. To turn this on, open **Settings → Maintenance → Diagnostics** and turn on **Send desktop error reports**. This setting is off by default and applies to this device. Builds made without an error tracker address do not show it. Reports include the app version, error category, and, for a slow request, the operation name and timeout threshold. Uncaught errors in packaged JavaScript can include a bundle filename and line number. Chat text, file paths, connection addresses, and request contents are excluded. Turning the setting off stops future reports.

## Relay connection diagnostics

The browser, desktop, mobile, and SSH clients never send relay spans to T3 or Axiom. A relay trace URL or token in an old build configuration cannot enable that exporter. The browser sends local diagnostic spans to the PutmanCode environment you connected to. That environment controls any explicitly configured OpenTelemetry export.

## Mobile app diagnostics

The mobile build includes no crash-report or relay-trace destination. Startup crash records can be reviewed locally in Diagnostics. A custom build can supply its own receiver with `PUTMANCODE_MOBILE_CRASH_REPORT_URL`. Sending crash reports then requires turning on **Send crash reports** in Settings.

## Agent activity for mobile notifications

When **Publish agent activity** is enabled on a host, it sends project and thread titles, model
names, activity status, and environment and thread identifiers to the T3 Connect relay for
[mobile notifications and live activities](./mobile-notifications.md). This is separate from
product events and relay diagnostics. The sharing setting controls it.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf). Saved endpoints are sent without headers (neither `T3CODE_OTLP_HEADERS` nor `OTEL_EXPORTER_OTLP_*HEADERS`). For a collector that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
