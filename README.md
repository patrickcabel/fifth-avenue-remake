# Fifth Avenue Sushi

Restaurant website plus a local pickup/reservation service desk.

The public marketing site and the staff dashboard are separate deployments. See
[STATIC-SITE.md](STATIC-SITE.md) for the split, Render setup, and local preview.

## Try the dashboard

For Docker Desktop, stop npm run dev if port 3000 is in use, then run:

    docker compose up --build -d

The dashboard uses the same localhost URL below. Frontend files are mounted
read-only for live changes; restart the container after backend changes with
docker compose restart service-desk.

Docker stores requests in a named volume, separately from existing host demo
data. Host records are not imported automatically. docker compose down keeps
the volume; adding -v deletes it. View status with docker compose ps.
The container runs as a non-root user and exposes its port only on localhost.

Alternatively, run without Docker:

Run npm run dev, then open http://localhost:3000/dashboard.html.
The preview automatically reloads when HTML, CSS, JavaScript, or SVG files change.
No dependency installation is required.

To use the host stand on an iPad over the same Wi-Fi, bind the preview to the
network and allow the iPad's address:

```
$env:BIND_HOST='0.0.0.0'
$env:ALLOWED_HOSTS='192.168.1.20:3000'
npm run dev
```

Then open `http://192.168.1.20:3000/dashboard.html` on the iPad (use the
computer's own LAN address) and sign in with an employee code and PIN. Allow Node
through the Windows Firewall for private networks. ALLOWED_HOSTS also adds extra
HTTPS origins to the host check and CORS; production uses it for
`https://app.fifthavenuesushi.ca`.

The dashboard includes simulated phone orders and reservations, queue filters,
search, a user-enabled chime, adjustable pickup estimates, acceptance,
reservation confirmation, declines with required reasons, and completed order
history. Requests now persist on the local server and synchronize between tabs
through a server event stream. Browser audio requires pressing Enable chime.
Previous browser-only demo data is not imported.

Orders are pickup-only. Staff set the preparation estimate before acceptance;
the dashboard records a pickup time in Calgary time. Orders progress through
pending → accepted → preparing → ready for pickup → collected (completed in
storage). Staff click **Start preparing** when the kitchen begins, which is the
last point a caller can cancel. Every order also receives a unique six-digit
confirmation number for phone callbacks. Legacy demo delivery orders are
excluded. Delivery remains with Skip and Uber Eats; this dashboard does not
import or manage their orders.

This is a local development system with staff sign-in and Vapi tool integration.
Use fictional customer information while testing. It has no production database,
payments, customer SMS,
driver dispatch, capacity checks, or guaranteed background alerts. The original
reservation form and external ordering links are unchanged.

## Local server

Vapi reservation tools are available for account-side setup:
get_reservation_context, submit_reservation_request, get_reservation_status,
check_reservation_slot, cancel_reservation.
Submissions use exact future Calgary dates/times and deduplicate by call ID
separately from pickup orders. Reservations from every source — website, phone
and staff — are confirmed automatically when the requested slot passes the
service-hours and capacity check. There is no pending state for new reservations;
an unavailable slot is rejected with an alternative suggested. Status lookups use
reservation name and phone. Multiple matches require selection. Callers can cancel
a reservation before its booked Calgary time, after an explicit read-back. Table
capacity and service hours are checked by check_reservation_slot.

The dashboard arrival graph shows confirmed reservation guests by hour for a
selected Calgary calendar date, with pending requests shown separately.
It updates with the shared request stream. This is arrival demand, not live
occupancy: walk-ins, pickup orders, and assumed dining durations are not counted.
Older demo reservations without calendar dates are excluded and noted.

Staff can add a phone reservation from New reservation in All requests or
Reservations. The form collects customer name, callback phone, future Calgary
date/time, party size (1–30), and notes. Bookings are confirmed automatically
when availability allows; there is no pending option. Confirmed bookings are saved
atomically with a decision event. Staff-saved bookings do not queue a customer
message.

Vapi callers can check a prior order with the six-digit confirmation number and
original callback phone, or with the customer name and original callback phone
number, using get_current_order_status. Phone formatting is normalized, including
optional +1 for North American numbers. The tool returns a status summary, not
customer contact details. Same-call lookups still work without parameters; paused
pickup does not block lookups. Names ignore case and repeated spaces. Active
orders are preferred over history. Multiple matches require selection by placement
date/time; the agent passes the selected candidate's orderId along with the same
verified details. Name-only and phone-only lookups are not provided.

Staff can pause/resume new pickup orders without interrupting existing orders
or reservations. The setting persists across restarts in pickup-settings.json.
GET /api/pickup-status reports service state; PATCH takes paused and revision.
GET /api/requests/:id provides the latest restaurant decision for local testing.
Intake supports optional requestKey for safe retries: the same key and details
return the original record; reusing a key with changed details returns 409.
The order form reuses its key for unchanged retries after a connection failure.
These endpoints prepare for a future phone adapter; they are not public webhooks.

Menu availability is managed from the dashboard header. Sold-out items remain
visible in staff pickup menus with a label and disabled Add button. They are
excluded from the available-items API and rejected on submission, including stale drafts.
Existing orders keep their saved item names/prices and can finish normally.
Availability persists until staff restores it, including after container restarts.
Overrides are stored beside requests in menu-availability.json in the data volume.
GET /api/staff/menu includes sold-out items; PATCH /api/staff/menu/:id takes
revision and available (boolean), rejecting conflicting changes from another tab.
These staff endpoints require a signed-in session. The app still needs production
hosting, HTTPS, database backups, and account-management planning before launch.

Records are saved atomically in work/data/requests.json, excluded from Git and
blocked from HTTP downloads. The server binds to loopback and supports one
process on one computer. It is not ready for public hosting.

The dashboard starts empty; use Simulate incoming request to populate it.
Staff decisions check record revisions, rejecting stale actions from other tabs.
Each request keeps a decision event history. Controls disable while saving or
disconnected. Reconnecting refreshes the queue from the server.

GET /api/requests lists records. POST /api/requests creates demo requests.
PATCH /api/requests/:id takes revision and action (time, accept, ready, complete,
decline), plus minutes for time or reason for decline.
GET /api/events provides change notifications.

Pickup orders now use menu IDs, quantities, and optional item notes. Names and
prices are resolved on the server from menu-data.json, ignoring submitted prices.
GET /api/menu returns the available pickup menu. The New pickup order form lets
staff search dishes, build an order, enter customer details, and submit for review.
The catalog is generated from the public menu with `node work/extract-menu.cjs`;
edit menu.html, rerun that command, and restart the server after changing dishes
or prices. Restaurant approval of prices and pickup eligibility is still required.
Alcohol is excluded. Required dish choices are currently entered as item requests
for staff review, not validated modifiers.
Subtotal excludes tax; payments are not connected. Customer confirmations now
queue through the notification outbox with retries and deliver through the
NOTIFICATION_WEBHOOK_URL provider; set that environment value to a webhook
endpoint to send queued confirmations.
Do not expose the API publicly. Restart npm run dev after server code changes.
Run npm test to verify validation, pickup transitions, conflict protection,
disk persistence, event history, and reservation confirmation.

## Production database

Set `DATABASE_URL` to run the service desk against PostgreSQL. When set, the
backend selects the `postgres` store (requests, outbox, reservation rules, menu
availability, pickup settings) and initializes the `fifth_*` schema on startup.
Local development without `DATABASE_URL` keeps using the JSON store under
`work/data/`, so local behaviour is unchanged.

For a self-hosted server (Oracle Cloud Always Free VM, Docker Compose, Cloudflare
Tunnel, nightly database backups), follow `deploy/oracle/README.md`.

## Next implementation milestone

Vapi pickup integration scaffolding is now included. Follow
integrations/vapi/SETUP.md for the Docker test tunnel, webhook credential,
assistant prompt, tool templates, and verification steps.
Only the dedicated authenticated tool listener (3002) should be forwarded.
The staff dashboard must stay local. Live Vapi calls require account setup;
no phone number, assistant, or paid call has been created automatically.

1. Move from local JSON storage to a production database with orders, order items,
   reservations, menu items, and an append-only decision/event log.
2. Add authenticated request creation and decision APIs. Validate menu item IDs,
   prices, quantities, service hours, and booking capacity on the
   server. Use integer cents and restaurant-local dates in America/Edmonton.
3. Connect the dashboard to a live event stream. Fetch missed events after
   reconnect; persist before notifying; deduplicate provider retries and prevent
   simultaneous staff decisions with transactional status transitions.
4. Connect a phone provider and voice agent. Read back customer details before
   submitting. Confirm submissions automatically when they pass availability
   checks. Transfer uncertain or unsupported requests to staff.
5. Send customer confirmations after committed decisions using an outbox with
   retries. Keep requested and confirmed times separately. Do not report a
   customer as notified until delivery status is known.
   The outbox with retries, requested-versus-confirmed times, the notified
   flag, and NOTIFICATION_WEBHOOK_URL delivery are implemented. Queued
   entries retry until delivery succeeds or attempts are exhausted.
6. Test with the restaurant before routing real calls. Decide pickup
   payment collection, reservation capacity rules, and unattended-request handling.

Source baseline: GitHub main commit 894374040029fb462b557beff32d56b395e20e21.
This workspace was populated through the GitHub connector; it is not a Git checkout.

## Staff reservation management

Pending and confirmed reservations can be edited, or cancelled before the booked
Calgary time, from their cards. Confirmed bookings can be marked arrived or
no-show; no-show is blocked before the scheduled time. Cancellation requires a
reason. Edits retain the existing confirmation state and record before/after
details with revision checks. Arrived, seated, completed, cancelled, and no-show
bookings move to History. Arrived and seated guests remain in the arrival graph;
completed, cancelled, and no-show bookings are excluded. Phone status lookups
report these outcomes, and callers can cancel before the booked time. Automatic
acceptance queues a customer confirmation through the outbox; staff-saved
bookings do not.

The host stand is the seating workspace for today’s service. It shows a floor map
with zones and individual tables, a reservation timeline, upcoming and arrived
reservations, and the walk-in waitlist. Hosts select a party and one or more open
tables (or drag a party onto a table) to seat it. Combined tables must seat the
whole party. Seated tables show a two-hour turn timer; finishing a visit marks
the table dirty until it is cleaned. Tables can also be marked dirty manually.
Reservations move `confirmed → arrived → seated → completed`; walk-ins move
`waiting → seated → completed` or `cancelled`. Seating is limited to today, and
the placeholder floor can be replaced under Edit floor.

## Staff sign-in

## Reservation rules

Reservation settings starts with 40 tables total and 10 protected for walk-ins,
leaving 30 bookable tables. Bookings use two-hour intervals; staff can assign
multiple tables to a party. Capacity uses peak simultaneous confirmed, arrived,
and seated table counts, not summed guest arrivals; seated parties count their
actual table combination. Pending requests do not hold capacity. Confirmation and
confirmed-booking edits recheck capacity and configured hours. A reservation from
any source that fails the check is rejected; callers choose another time. Phone
requests use one provisional table and require staff review of allocation.

Default reservation service hours are Mon–Fri 11:00–21:00 and Sat–Sun 12:00–21:00,
matching https://www.fifthavenuesushi.ca/location-hours/ (checked October 30, 2026).
Reservations can start up until closing time: any 30-minute slot before close is
bookable, so the latest start is 20:30 for a 21:00 close. Staff can set a
same-day window or mark a day closed. A booking does not have to finish before
closing; its two-hour window still counts against capacity. Existing bookings
are flagged rather than cancelled when rules change.
No overnight windows are implemented. Individual tables, seats, and zones live on
the host stand. The floor matches the hand-drawn seatmap: 5–8 by the door, 9–11
and 13–15 flanking the centre aisle, 1–4 up the left column, 12 below the aisle,
booths 16–19 along the right wall, and the 20-seat tatami room. Names, seats,
shapes, and zones stay editable from the floor plan dialog.

Confirmed reservations not marked arrived are automatically cancelled after
15 minutes, with a saved cancellation reason and event in History. The server
checks every 30 seconds, on dashboard reads and Vapi tools, and on startup after
downtime. It must be running for timely cancellation; no customer message is sent.
Staff must mark guests arrived promptly. Arrived and seated bookings are never
auto-cancelled. The host stand records check-out explicitly when a visit is
finished; it does not infer completion from the turn timer.

Staff APIs: GET/PATCH /api/reservation-rules, POST /api/reservation-check,
GET /api/host, PATCH /api/host/layout, PATCH /api/host/tables/:id,
POST/PATCH /api/host/waitlist, and the existing reservation action endpoint
(PATCH /api/requests/:id) for `seat_reservation`, `move_reservation`, and
`complete_reservation`.
Vapi: check_reservation_slot (date, time, guests) returns a provisional slot check.
Existing get_reservation_context exposes the two-hour and 15-minute policies.

## Staff account setup

After deploying this update with docker compose up --build -d service-desk, open
/dashboard.html. On first visit, create a username and password (12+ characters).
One local staff account is supported. Passwords are stored as salted scrypt hashes
in staff-account.json alongside the requests in the persistent data volume.
Existing orders and reservations are preserved. No default password is created.

Staff APIs require a session cookie (HttpOnly, SameSite=Strict). Sessions expire
after 12 hours or a backend restart. Sign out revokes the session. Login attempts
are limited after repeated failures. The health endpoint is /api/health and does
not return customer data. Docker health checks use this endpoint.

The Vapi listener on port 3002 continues using its separate bearer token; no Vapi
configuration changes are needed. Keep port 3000 local. Use HTTPS and a complete
account recovery/management design before deploying remotely.

## Dashboard update transport

Dashboard components share a single short polling loop through authenticated
/api/updates (every 2 seconds when visible, 10 seconds in the background). It
notifies components only when data changes and reloads frontend source changes.
This replaces multiple persistent browser EventSource connections, which could
exhaust localhost HTTP connections and leave settings requests queued. Close
old dashboard tabs and reopen after deploying this change.

Default-hour migration fills previously unconfigured days once, preserving custom
hours and closed days. Use Use restaurant hours, then Save settings, to reset all
seven days. Table counts, walk-in allowances and existing bookings are preserved.

## Automatic backups

Hourly local snapshots are written to the host backups folder, outside the
Docker data volume. The latest 168 regular copies are retained; Backups in the
staff dashboard shows status and supports Back up now. Snapshots include saved
requests, settings and staff account hashes, not .env or source code.
See BACKUPS.md for setup, verification and offline restore commands. A restore
takes a safety copy first. Copy the folder to private external storage to protect
against loss of this computer; local snapshots alone do not cover disk failure.
When `DATABASE_URL` selects hosted Postgres, the dashboard hides this local-file
backup control because live data is in Postgres; use the database provider's
backup tools instead.

## Incoming request alerts

Chime is on by default, with waiting-request reminders every 30 seconds.
A staff mute preference is remembered in this browser and synchronized across tabs.
When the browser blocks autoplay, the first click or key press in the dashboard
unlocks audio; a separate Enable chime action is not needed unless it was muted. Pending
requests remain visible in a banner and browser-tab count; acceptance/decline
stops reminders when no requests remain. Snooze pauses alerts for five minutes
and is shared between tabs in the same browser. Browser notifications are opt-in
and contain no customer contact details. Alerts pause while disconnected.
Keep the dashboard open during service: background browser throttling, a sleeping
computer, or closing the page can prevent sound/notifications. This is not a
server-side push service.

## Employee codes and PINs

Staff sign in with an assigned four-digit employee code and four-digit PIN.
Leading zeros are preserved. A new installation creates its first manager code
on the sign-in screen. Existing managers can choose Use previous manager login,
then open Team access from the dashboard sidebar (or header) to create employee
codes without losing current access. The Team access page is manager-only.
Managers can add staff/managers, reset PINs, and activate/deactivate accounts.
PIN resets and deactivation invalidate that employee’s active sessions. Repeated
failed numeric sign-ins are limited by employee code and device address. PINs are
stored as salted hashes in staff-codes.json, covered by backups. Staff account
management APIs require a manager session; regular service-desk access remains
available to staff. Request create/change events record the signed-in employee.

## Recover manager access locally

If previous credentials are unavailable, stop the backend, then run the interactive
recovery tool from PowerShell in the project folder:

    docker compose stop service-desk
    docker compose run --rm --no-deps service-desk node work/recover-manager.cjs
    docker compose up -d service-desk

Choose a manager name, four-digit code, and four-digit PIN privately. PIN entry
is hidden and confirmed. An existing manager code can be reset; a staff code
will not be silently promoted. The tool creates a safety backup before changing
manager access and preserves existing credentials, orders, reservations and settings.
There is no public password-reset endpoint.
