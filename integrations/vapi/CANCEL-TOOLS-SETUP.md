# Caller cancellation: setup guide

Two new tools let a caller cancel a pickup order or a reservation by phone:

| Tool | Cancels | Refuses |
|---|---|---|
| `cancel_pickup_order` | orders in `pending` or `accepted` | `preparing` (kitchen started), `ready`, `completed`, `declined` |
| `cancel_reservation` | `pending` or `confirmed` reservations before their booked time | `arrived`, `seated`, `completed`, `no_show`, `declined`, or once the booked time has arrived |

Both take only the original callback number and, optionally, the request reference.
`cancel_pickup_order` also accepts the six-digit order confirmation number. No
field is required: with no arguments the tool acts on the request placed on the
current call, and with a phone number it finds that caller's request. A bare
reference is only trusted on the call that created it, so a callback cannot cancel
someone else's request by guessing an ID.

The assistant must still read the request back and get an explicit yes before
calling either tool. That confirmation step now lives in the prompt, not in the
tool schema.

Timing rules enforced by the server:

- An order can be cancelled while it is `pending` or `accepted`. Once staff click
  **Start preparing**, the order moves to `preparing` and cancellation is refused.
- A reservation can be cancelled only before its booked Calgary date and time.
  Once that minute arrives, cancellation is refused even if it is still `pending`
  or `confirmed`.

Cancellations appear immediately on the staff dashboard: the request moves to
**History** with status `cancelled` and the reason, and a cancellation notice is
queued in the notification outbox.

---

## 1. Deploy the server first

The tools do not exist on the live service until the build containing them is
running.

1. Render → **fifth-avenue-demo** → **Manual Deploy** → **Deploy latest commit**.
2. Wait for the build, then open
   `https://fifth-avenue-demo.onrender.com/api/health`.

Expected:

```json
{"ok":true,"database":{"backend":"postgres","ready":true,"pendingWrites":0,"degraded":false}}
```

3. Confirm the endpoint is protected (a 401 is correct, a 404 means the old build
   is still live):

```powershell
$body='{"message":{"type":"tool-calls","call":{"id":"setup-check"},"toolCallList":[{"id":"t1","function":{"name":"cancel_pickup_order","arguments":"{}"}}]}}'
try { Invoke-WebRequest -Uri https://fifth-avenue-demo.onrender.com/vapi/tools -Method POST -Body $body -ContentType 'application/json' -UseBasicParsing } catch { $_.Exception.Response.StatusCode.value__ }
```

---

## 2. Add the two tools in Vapi

You need the same **Server URL** and **credential** that your existing Fifth Avenue
tools use:

- Server URL: `https://fifth-avenue-demo.onrender.com/vapi/tools`
- Credential: the same Vapi custom credential that sends
  `Authorization: Bearer <VAPI_WEBHOOK_SECRET>` (32+ characters)

### Option A — import the JSON

In Vapi → **Tools** → **Create Tool**, choose **Function**, and paste the two
objects below one at a time (replace `YOUR_EXISTING_VAPI_CREDENTIAL_ID` with the
credential ID your current tools use). If your existing tools set the header
directly instead of using a credential, copy that same `server` block onto these
two tools.

```json
{
  "type": "function",
  "async": false,
  "function": {
    "name": "cancel_reservation",
    "description": "Cancel a pending or confirmed reservation before its booked time. Identify it first with get_reservation_status. Cannot cancel arrived, seated, completed, no-show or declined reservations, or one whose booked time has arrived.",
    "parameters": {
      "type": "object",
      "properties": {
        "phone": { "type": "string", "description": "Callback phone number used when booking." },
        "reservationId": { "type": "string", "description": "Reservation reference from the original request." }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  "server": {
    "url": "https://fifth-avenue-demo.onrender.com/vapi/tools",
    "credentialId": "YOUR_EXISTING_VAPI_CREDENTIAL_ID"
  }
}
```

```json
{
  "type": "function",
  "async": false,
  "function": {
    "name": "cancel_pickup_order",
    "description": "Cancel a pending or accepted pickup order before the kitchen starts preparing it. Identify it first with get_current_order_status. Preparing, ready, completed or declined orders cannot be cancelled by phone.",
    "parameters": {
      "type": "object",
      "properties": {
        "phone": { "type": "string", "description": "Callback phone number used when placing the order." },
        "orderId": { "type": "string", "description": "Order reference from the original order." },
        "confirmationNumber": { "type": "string", "description": "Six-digit order confirmation number given to the caller." }
      },
      "required": [],
      "additionalProperties": false
    }
  },
  "server": {
    "url": "https://fifth-avenue-demo.onrender.com/vapi/tools",
    "credentialId": "YOUR_EXISTING_VAPI_CREDENTIAL_ID"
  }
}
```

### Option B — duplicate an existing tool

1. Open one of your working tools (for example `get_current_order_status`).
2. Use **Duplicate**, then rename it and replace the name, description and
   parameter schema with the block above.
3. Leave the `server` block untouched — it already has the correct URL and
   credential.

### Option C — dashboard form

Create each tool by hand with the same fields as the JSON: name, description,
the parameters listed under **Required** and **Optional** below, and the shared
server settings.

| Tool | Required | Optional |
|---|---|---|
| `cancel_reservation` | none | `phone`, `reservationId` |
| `cancel_pickup_order` | none | `phone`, `orderId`, `confirmationNumber` |

---

## 3. Attach both tools to the assistant

Vapi → **Assistants** → your Fifth Avenue assistant → **Tools** (or Model → Tools,
depending on your dashboard version) → add both new tools.

If you keep tools in a shared "tool set", add them there instead. Either way the
assistant must list both tools, otherwise the model will never call them.

---

## 4. Update the assistant prompt

Add these two sections to the assistant's system prompt. Remove any line that says
cancellations are unsupported.

```
CANCELLING AN ORDER
Only a pending or accepted pickup order can be cancelled by phone.
Once the kitchen starts preparing the order, it is too late.
1. Identify the order first: call get_current_order_status with the six-digit
   confirmation number and callback phone, or with the customer name and callback
   phone, or with no parameters for an order placed on this call.
   Never cancel from memory.
2. State what will be cancelled (confirmation number and items or pickup time) and
   ask a clear yes/no question. Do not cancel until the caller explicitly says yes.
3. Call cancel_pickup_order with the callback phone number and, when available,
   the confirmation number or the selected orderId. Never guess between matches.
4. Read back its customerMessage. Cancellation is immediate.
If the order is preparing, explain that the kitchen has started preparing it and
it is too late to cancel. If it is ready, completed or declined, the tool also
refuses: apologise and ask the caller to contact restaurant staff. If it is
already cancelled, say so and do not cancel twice. Never claim a refund, credit
or payment reversal was issued.
```

```
CANCELLING A RESERVATION
Only a pending or confirmed reservation can be cancelled, and only before its
booked time. Once the booked time arrives, it is too late to cancel by phone.
1. Identify it first with get_reservation_status using the customer name and
   callback phone, or with no parameters for a reservation submitted on this call.
2. Read back the date, time and party size and ask a clear yes/no question. Do not
   cancel until the caller explicitly confirms.
3. Call cancel_reservation with the callback phone number and, when the lookup
   returned candidates, the selected reservationId. Never guess between matches.
4. Read back its customerMessage. Cancellation is immediate and the table is
   released. Never claim a refund or payment reversal was issued.
Arrived, no-show and declined reservations cannot be cancelled by phone: refer to
staff. If the booked time has arrived or passed, explain that it is too late to
cancel. If it is already cancelled, say so and do not cancel twice.
```

Also update the scope line so the assistant knows cancellation is in scope:

```
You can cancel a pickup order while it is pending or accepted, before the
kitchen starts preparing it, and a reservation before its booked time.
```

Then **Publish** the assistant.

---

## 5. Test before the meeting

Create one throwaway order and one throwaway reservation, then run these calls.

### Cancel an order

| Step | Say | Expected |
|---|---|---|
| 1 | "I'd like to cancel my pickup order." | Assistant asks for the confirmation number or name and callback number |
| 2 | Give the details | Assistant calls `get_current_order_status` first |
| 3 | Assistant reads back the order | It must ask for a clear yes |
| 4 | "Yes, cancel it." | `cancel_pickup_order` runs with the phone number, order leaves the active board |

Dashboard: the card moves to **History** → Pickup history, status `cancelled`,
reason shown under the card.

### Cancel a reservation

Same flow with `get_reservation_status` → `cancel_reservation`, before the booked
time. The table is released immediately, so `check_reservation_slot` for that time
will allow a new booking.

### Refusals that must work

| Situation | Expected answer |
|---|---|
| Order already `preparing` (kitchen started) | "The kitchen has already started preparing this order, so it is too late to cancel" |
| Order still `accepted` | Cancellation succeeds; `accepted` is before preparation |
| Order already `ready` | "It's already ready for pickup, please contact the restaurant" |
| Reservation already `arrived` | "This reservation can no longer be cancelled by phone" |
| Reservation booked time has arrived | "It is too late to cancel" |
| Caller says "cancel" but never confirms | Tool is not called at all |
| Wrong phone number | "Unable to verify an order with that phone number" |
| Two orders with the same phone number | Assistant asks which one, then calls again with `orderId` |
| Cancelling the same thing twice | "This order is already cancelled" |

---

## 6. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Tool returns `404` | Old build still live | Redeploy, check `/api/health` |
| `401 Unauthorized` | Wrong or missing bearer credential | Reuse the credential from a working tool |
| `503 Vapi webhook is not configured` | `VAPI_WEBHOOK_SECRET` missing/short on Render | Set it to the same 32+ char value |
| Assistant says "completed successfully" but nothing changed | The tool returned an `error` field; Vapi shows HTTP 200 | Read the `error` text; the assistant must treat it as a failure |
| Cancellation works but the dashboard does not update | Dashboard not signed in or SSE blocked | Reload the dashboard; it polls as a fallback |
| `Unable to save the request right now` | Database write failed | Check `/api/health` for `degraded: true` |

---

## 7. Rollback

Remove the two tools from the assistant and delete the cancellation sections from
the prompt. No database change is needed: `cancelled` is a normal status that the
dashboard already understands.
