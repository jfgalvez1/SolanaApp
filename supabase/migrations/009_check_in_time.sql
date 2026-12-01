-- Optional arrival time for a reservation (24-hour HH:MM). Empty means the usual villa time.
-- Run in Supabase SQL Editor. Safe to re-run.

alter table reservations
  add column if not exists check_in_time text;

alter table booking_requests
  add column if not exists check_in_time text;
