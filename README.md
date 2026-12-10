# track_expense

A new Flutter project.

## Run Tap-It with MongoDB

Start MongoDB, then run `npm ci` and `npm start` from [backend](./backend).
Configure `MONGODB_URI` and a strong random `JWT_SECRET` in the server environment.
To enable password recovery, set these **backend-only** environment variables:

- `RESEND_API_KEY`: a Resend API key with email sending permission.
- `RECOVERY_FROM_EMAIL`: a sender address on a verified Resend domain.
- `RECOVERY_OTP_SECRET`: a separate random secret of at least 32 bytes, shared by all backend instances.

Without this configuration, recovery returns HTTP 503. Each email code lasts
10 minutes, allows five attempts, and can change the password only once.
Set `BASE_URL` to the server origin reachable by the phone/browser for profile
photo links. MongoDB credentials belong on the server, never in Flutter.

The local API defaults to port 5010. Run `flutter run` for an Android emulator
or desktop development. For a physical device or deployed app, pass the reachable
API URL, including `/api`, e.g.
`flutter run --dart-define=API_BASE_URL=https://your-api.example/api`.
Use HTTPS for deployed builds. The health endpoint is `GET /api/health`.

Changing the connection does not copy old accounts, documents, or photos.
The existing [import utility](./backend/migrateFromAppwriteSql.js) expects a
specific Appwrite JSON export and validates its record counts. Run its
`--dry-run` from the backend directory before importing historical records.

## Getting Started

This project is a starting point for a Flutter application.

A few resources to get you started if this is your first Flutter project:

- [Lab: Write your first Flutter app](https://docs.flutter.dev/get-started/codelab)
- [Cookbook: Useful Flutter samples](https://docs.flutter.dev/cookbook)

For help getting started with Flutter development, view the
[online documentation](https://docs.flutter.dev/), which offers tutorials,
samples, guidance on mobile development, and a full API reference.
"# Money_Calc" 
"# Tap-It" 
"# Tap-It" 
