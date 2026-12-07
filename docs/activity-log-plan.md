# Activity log plan

A record of what happened to each booking, reservation, and expense: who did it, when, and what changed. Today those writes go straight to Supabase and only the latest row is kept. Approving a request sets `status` and `reviewed_at`, but nothing says who approved it or what the dates were before an edit.

## What this is

Two views of the same log:

1. **Per record.** On a reservation or booking request, a short history of that stay: submitted, approved, dates changed, moved to the other villa, cancelled, deleted.
2. **Property feed.** A page of recent actions for the villa selected in the navbar, newest first.

The log is append-only. Rows are inserted and read. They are not edited or deleted from the app.

Past actions are not reconstructed. `created_at` and `reviewed_at` exist, but they do not store who acted or what changed. The feed starts from the day this ships.

## Events to record

Each successful write below adds one log row. A failed save adds nothing.

| Action | Where it happens today | Example summary |
| --- | --- | --- |
| `booking_request.submitted` | `POST /api/bookings/from-form` | Google Form submitted a request for Ana Cruz, Jun 12–14 |
| `booking_request.approved` | Approve on Booking Requests | You approved Ana Cruz and created a confirmed reservation |
| `booking_request.rejected` | Reject on Booking Requests | You rejected Ana Cruz |
| `reservation.created` | New reservation form | You added a reservation for Ana Cruz, Jun 12–14 |
| `reservation.updated` | Edit reservation form | You changed Ana Cruz: check-out Jun 14 → Jun 15, price ₱5,000 → ₱7,500 |
| `reservation.moved` | Move villa on the dashboard | You moved Ana Cruz from Solana Villa to Villa 2 |
| `reservation.deleted` | Delete on Reservations | You deleted the reservation for Ana Cruz, Jun 12–14 |
| `expense.created` | Expenses form | You added Pool chemicals, ₱800 |
| `expense.updated` | Expenses form | You changed Pool chemicals: ₱800 → ₱950 |
| `expense.deleted` | Expenses | You deleted Pool chemicals, ₱800 |

Approving is one event, even though the code inserts a reservation and then updates the request. The row points at both ids so it shows on the request and on the new reservation.

Inventory, sales, the safety code, and profile edits stay out of the first version. They can use the same table later.

## Table

New migration: `supabase/migrations/011_activity_logs.sql`.

```sql
create table activity_logs (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references properties(id),
  actor_id uuid references auth.users(id),
  actor_name text not null,
  action text not null,
  entity_type text not null,          -- booking_request | reservation | expense
  entity_id uuid,                     -- null only if we never received an id
  related_type text,                  -- the other record, when one action touches two
  related_id uuid,
  summary text not null,
  changes jsonb not null default '[]',
  created_at timestamptz not null default now()
);

create index activity_logs_property_created_idx
  on activity_logs (property_id, created_at desc);

create index activity_logs_entity_idx
  on activity_logs (entity_type, entity_id, created_at desc);

create index activity_logs_related_idx
  on activity_logs (related_type, related_id, created_at desc);
```

`actor_id` is the signed-in user. `actor_name` is a copy of `profiles.full_name`, or the email if the name is empty, taken at the moment of the action. The form webhook has no signed-in user, so `actor_id` is null and `actor_name` is `Google Form`.

`changes` is a list of `{ field, from, to }` for edits and moves. Creates, approvals, rejections, and deletes store `[]` and put the facts in `summary`, plus enough guest and date text that the line still makes sense after the row is gone.

A deleted reservation disappears from `reservations`, so the log must not depend on a join to render. `summary` is the line the page shows.

## Who can read and write

Same rule as booking requests: a user can see logs for properties they own.

- `select` when `property_id` belongs to `auth.uid()`.
- `insert` when `property_id` belongs to `auth.uid()`, and `actor_id` is `auth.uid()`.
- No `update` or `delete` policy. The browser cannot rewrite history.

The Google Form route uses the service role, which bypasses these policies, and inserts the `booking_request.submitted` row itself.

## How a write gets logged

Add `lib/activityLog.ts` with one function, `logActivity`. Screens call it only after the Supabase write succeeds.

```ts
logActivity({
  propertyId,
  action: 'booking_request.approved',
  entityType: 'booking_request',
  entityId: request.id,
  relatedType: 'reservation',
  relatedId: reservation.id,
  summary: `Approved ${guest} and created a ${status} reservation`,
  changes: [],
})
```

The helper loads the current user and profile name, then inserts one `activity_logs` row. If the insert fails, show a small warning. The booking itself already saved; do not roll it back and do not block the screen on the log.

Call sites:

- `app/booking-requests/page.tsx` — `handleApprove`, `handleReject`
- `app/reservations/page.tsx` — save (create vs update) and `handleDelete`. On update, diff the form against the row already on screen and pass only fields that changed.
- `app/page.tsx` — `moveReservation`, with from-villa and to-villa in `changes`
- `app/expenses/page.tsx` — create, update, delete
- `app/api/bookings/from-form/route.ts` — after the booking request insert

Edits worth naming in `changes`: guest name, dates, times, guests, price, status, contact, stay type, notes, villa, and for expenses the description, amount, category, and date.

## Screens

**Activity page** at `/activity`, linked from the navbar after Booking Requests. It lists the current villa’s log, 50 at a time, with a “Load more” button. Each row shows the time, the summary, and the action as a short label (Approved, Rejected, Reservation edited, and so on). A filter for action type is enough for the first version: All, Booking requests, Reservations, Expenses.

**History on a record.** Booking Requests already has pending, approved, and rejected lists. Under the open review, and on each reservation row’s edit view, show the events whose `entity_id` or `related_id` matches that record, oldest first. That is the history of that stay. The property feed stays newest first.

Empty state: “No activity yet.”

## Types

Add the `activity_logs` table to `lib/database.types.ts` in the same shape as the other tables (`Row`, `Insert`, `Update`).

## Build order

1. Migration and types. Run `011_activity_logs.sql` in the Supabase SQL editor, same as the earlier migrations.
2. `logActivity` helper.
3. Wire the five call sites. Approvals and reservation create, edit, and delete first; expenses and the form webhook in the same pass.
4. `/activity` page and the navbar link.
5. History block on the booking-request review and the reservation form.

## How to check it

- Submit a form booking and confirm one “submitted” line with actor Google Form.
- Approve it and confirm one “approved” line on both the request and the new reservation, with your name.
- Reject a different request and confirm one “rejected” line.
- Edit a date and a price and confirm the summary names both changes.
- Move a stay to the other villa and confirm the line names both villas. It should show on the destination villa’s feed, because `property_id` is the villa after the move. Also store the source villa id inside `changes` so the line can still be found from the old villa if we add that later.
- Delete a reservation and confirm the line remains after the row is gone.
- Sign-in check: the log insert uses your user id, and another account’s villas do not appear.

## Left for later

- Inventory and sales on the tracker page.
- Hiding or trimming logs. Not needed while the table is small. If it grows, keep one year on the activity page and leave the per-stay history intact.
- Writing the log from a database trigger. That would catch edits made in the Supabase dashboard, but it would split an approval into two generic row changes. The explicit helper keeps one readable line per action, which is what the screens need.
