# Render live deployment

This deployment uses a free Docker web service with a free Render PostgreSQL database.
Local Docker data and credentials are not uploaded.

1. In Render choose **New → Blueprint**, connect `patrickcabel/fifth-avenue-remake`, and select branch `demo/first-build-2026-10-30`. Use the root `render.yaml`.
2. Confirm the service plan is **Free** and the attached database plan is **Free**.
3. Fill the prompted environment values:
   - `VAPI_WEBHOOK_SECRET`: a random shared token of at least 32 characters. This is not your Vapi API key. Use the same token in Vapi's bearer authorization credential.
   - Manager credentials are supplied through the staff code/PIN environment values or created through staff account setup; there is no public password reset.
4. Deploy. The service initializes the PostgreSQL schema (`fifth_*` tables) when `DATABASE_URL` is set. Requests, reservations, menu availability, pickup settings, reservation rules, staff sign-in codes and the notification outbox are all stored there, so data survives restarts and redeploys.
5. Open `https://YOUR-SERVICE.onrender.com/dashboard.html`, then sign in with the staff manager code and PIN before using the service desk.
6. Change every connected Vapi tool's Server URL to `https://YOUR-SERVICE.onrender.com/vapi/tools`. Keep its function schema and attach the matching bearer credential. Publish the tools and assistant.
7. Place a fictional pickup order and reservation through Vapi. Confirm that both appear, chime, and return staff decisions on a callback. Test decline reasons too.

Before the meeting, open the dashboard a few minutes early and leave it open. Free services sleep after 15 minutes without traffic and can take about a minute to wake. A sleeping instance can cause a Vapi tool timeout; wake it in the browser before calling.

Health check: `/api/health` returns `{"ok":true,"database":{...}}`. `database.backend` should be `postgres` and `database.ready` should be `true`; if `degraded` is `true` the app is running from memory because the database connection failed — check that the Render PostgreSQL instance is running and that `DATABASE_URL` is attached. The boot log line `Database schema ready.` confirms a healthy database. If deployment fails, check Render logs for invalid manager credentials, a missing webhook secret, or database connection failures. Never paste secrets into GitHub or chat.

Reference: https://render.com/docs/free
