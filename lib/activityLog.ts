import { format } from 'date-fns'
import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase } from './supabaseClient'
import { Database, Json } from './database.types'
import { resolveCheckInTime, resolveCheckOutTime, stayTypeLabel } from './stayType'

export type ActivityAction =
  | 'booking_request.submitted'
  | 'booking_request.approved'
  | 'booking_request.rejected'
  | 'reservation.created'
  | 'reservation.updated'
  | 'reservation.moved'
  | 'reservation.deleted'
  | 'expense.created'
  | 'expense.updated'
  | 'expense.deleted'

export type ActivityEntityType = 'booking_request' | 'reservation' | 'expense'

export type ActivityChange = {
  field: string
  from: string
  to: string
  from_id?: string
}

export type ActivityLogResult = { ok: true } | { ok: false; error: string }

type ActivityEntry = {
  propertyId: string
  actorId: string | null
  actorName: string
  action: ActivityAction
  entityType: ActivityEntityType
  entityId: string | null
  relatedType?: ActivityEntityType | null
  relatedId?: string | null
  summary: string
  changes?: ActivityChange[]
}

type ReservationSnapshot = {
  guest_name: string
  check_in: string
  check_out: string
  pax?: number | null
  total_price: number
  status?: string | null
  notes?: string | null
  contact_number?: string | null
  check_in_preference?: string | null
  stay_type?: string | null
  check_in_time?: string | null
  check_out_time?: string | null
}

type ExpenseSnapshot = {
  description: string
  amount: number
  category: string
  date: string
}

const ACTION_LABELS: Record<ActivityAction, string> = {
  'booking_request.submitted': 'Submitted',
  'booking_request.approved': 'Approved',
  'booking_request.rejected': 'Rejected',
  'reservation.created': 'Reservation added',
  'reservation.updated': 'Reservation edited',
  'reservation.moved': 'Reservation moved',
  'reservation.deleted': 'Reservation deleted',
  'expense.created': 'Expense added',
  'expense.updated': 'Expense edited',
  'expense.deleted': 'Expense deleted',
}

export function actionLabel(action: string): string {
  return ACTION_LABELS[action as ActivityAction] || action
}

export function isMissingActivityTable(message: string): boolean {
  return /activity_logs/i.test(message) && /schema cache|does not exist|could not find/i.test(message)
}

export function activitySaveWarning(error: string | undefined): string {
  if (error && isMissingActivityTable(error)) {
    return 'Your change was saved, but the activity log is not in the database yet. In the Supabase SQL Editor, run supabase/migrations/011_activity_logs.sql.'
  }
  return `Your change was saved, but it could not be added to the activity log. ${error || ''}`.trim()
}

export function warnIfActivityFailed(result: ActivityLogResult) {
  if (result.ok) return
  alert(activitySaveWarning(result.error))
}

export function formatPeso(amount: number): string {
  const value = Number(amount)
  const formatted = Number.isInteger(value)
    ? value.toLocaleString('en-US')
    : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `₱${formatted}`
}

function dateOnly(iso: string): Date | null {
  const match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return date
}

export function formatStayRange(checkIn: string, checkOut: string): string {
  const start = dateOnly(checkIn)
  const end = dateOnly(checkOut)
  if (!start || !end) return `${checkIn}–${checkOut}`
  if (format(start, 'yyyy-MM-dd') === format(end, 'yyyy-MM-dd')) return format(start, 'MMM d')
  if (format(start, 'yyyy-MM') === format(end, 'yyyy-MM')) {
    return `${format(start, 'MMM d')}–${format(end, 'd')}`
  }
  if (format(start, 'yyyy') === format(end, 'yyyy')) {
    return `${format(start, 'MMM d')}–${format(end, 'MMM d')}`
  }
  return `${format(start, 'MMM d, yyyy')}–${format(end, 'MMM d, yyyy')}`
}

function formatLogDate(iso: string, withYear: boolean): string {
  const date = dateOnly(iso)
  if (!date) return String(iso || '').trim() || 'none'
  return format(date, withYear ? 'MMM d, yyyy' : 'MMM d')
}

function shown(value: string): string {
  return value.trim() || 'none'
}

export function describeEdits(changes: ActivityChange[]): string {
  return changes.map(change => `${change.field} ${change.from} → ${change.to}`).join(', ')
}

export function reservationChanges(
  before: ReservationSnapshot,
  after: ReservationSnapshot,
  slug?: string | null
): ActivityChange[] {
  const changes: ActivityChange[] = []
  const push = (field: string, from: string, to: string) => {
    if (from !== to) changes.push({ field, from, to })
  }

  push('guest', before.guest_name.trim(), after.guest_name.trim())

  if (before.check_in.slice(0, 10) !== after.check_in.slice(0, 10)) {
    const withYear = before.check_in.slice(0, 4) !== after.check_in.slice(0, 4)
    push('check-in', formatLogDate(before.check_in, withYear), formatLogDate(after.check_in, withYear))
  }
  if (before.check_out.slice(0, 10) !== after.check_out.slice(0, 10)) {
    const withYear = before.check_out.slice(0, 4) !== after.check_out.slice(0, 4)
    push('check-out', formatLogDate(before.check_out, withYear), formatLogDate(after.check_out, withYear))
  }

  push(
    'check-in time',
    resolveCheckInTime(before.check_in_time, slug, before.stay_type),
    resolveCheckInTime(after.check_in_time, slug, after.stay_type)
  )
  push(
    'check-out time',
    resolveCheckOutTime(before.check_out_time, slug, before.stay_type),
    resolveCheckOutTime(after.check_out_time, slug, after.stay_type)
  )
  push('guests', String(before.pax ?? 2), String(after.pax ?? 2))
  if (Number(before.total_price) !== Number(after.total_price)) {
    push('price', formatPeso(before.total_price), formatPeso(after.total_price))
  }
  push('status', before.status || 'none', after.status || 'none')
  push('contact', shown(before.contact_number || ''), shown(after.contact_number || ''))
  push('stay type', shown(stayTypeLabel(before.stay_type)), shown(stayTypeLabel(after.stay_type)))
  push('check-in preference', shown(before.check_in_preference || ''), shown(after.check_in_preference || ''))
  push('notes', shown(before.notes || ''), shown(after.notes || ''))
  return changes
}

export function expenseChanges(before: ExpenseSnapshot, after: ExpenseSnapshot): ActivityChange[] {
  const changes: ActivityChange[] = []
  const push = (field: string, from: string, to: string) => {
    if (from !== to) changes.push({ field, from, to })
  }
  push('description', before.description.trim(), after.description.trim())
  if (Number(before.amount) !== Number(after.amount)) {
    push('amount', formatPeso(before.amount), formatPeso(after.amount))
  }
  push('category', before.category.trim(), after.category.trim())
  if (before.date.slice(0, 10) !== after.date.slice(0, 10)) {
    const withYear = before.date.slice(0, 4) !== after.date.slice(0, 4)
    push('date', formatLogDate(before.date, withYear), formatLogDate(after.date, withYear))
  }
  return changes
}

export async function recordActivity(
  client: SupabaseClient<Database>,
  entry: ActivityEntry
): Promise<ActivityLogResult> {
  const { error } = await client.from('activity_logs').insert({
    property_id: entry.propertyId,
    actor_id: entry.actorId,
    actor_name: entry.actorName,
    action: entry.action,
    entity_type: entry.entityType,
    entity_id: entry.entityId,
    related_type: entry.relatedType ?? null,
    related_id: entry.relatedId ?? null,
    summary: entry.summary,
    changes: (entry.changes ?? []) as Json,
  })
  if (error) return { ok: false, error: error.message }
  return { ok: true }
}

export async function logActivity(
  entry: Omit<ActivityEntry, 'actorId' | 'actorName'>
): Promise<ActivityLogResult> {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: 'Not signed in' }

  let actorName = user.email || 'Signed-in user'
  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name, email')
    .eq('id', user.id)
    .maybeSingle()
  const fullName = profile?.full_name?.trim()
  const email = profile?.email?.trim() || user.email
  if (fullName) actorName = fullName
  else if (email) actorName = email

  return recordActivity(supabase, {
    ...entry,
    actorId: user.id,
    actorName,
  })
}
