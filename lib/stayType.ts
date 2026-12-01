export const OVERNIGHT_STAY = 'Overnight (12:00 PM – 9:00 AM)'
export const DAY_TOUR_STAY = 'Day Tour (11:00 AM – 9:00 PM)'

export const STAY_TYPE_OPTIONS = [OVERNIGHT_STAY, DAY_TOUR_STAY] as const

export const OVERNIGHT_TIMES = { checkIn: '12:00 PM', checkOut: '9:00 AM' }
export const DAY_TOUR_TIMES = { checkIn: '11:00 AM', checkOut: '9:00 PM' }
export const VILLA_1_TIMES = { checkIn: '2:00 PM', checkOut: '11:00 AM' }

export type StaySchedule = { label: string; checkIn: string; checkOut: string; note?: string }

export function isDayTour(value: string | null | undefined): boolean {
  return /day\s*tour/i.test(value || '')
}

/** "Day Tour" or "Overnight". The hours are shown on the check-in and check-out lines. */
export function stayTypeLabel(value: string | null | undefined): string {
  const text = (value || '').trim()
  if (!text) return ''
  if (isDayTour(text)) return 'Day Tour'
  if (/overnight/i.test(text)) return 'Overnight'
  return text.replace(/\s*\([^)]*\)\s*$/, '').trim()
}

export function stayTypeOptions(current: string): string[] {
  const trimmed = current.trim()
  if (trimmed && !STAY_TYPE_OPTIONS.includes(trimmed as (typeof STAY_TYPE_OPTIONS)[number])) {
    return [trimmed, ...STAY_TYPE_OPTIONS]
  }
  return [...STAY_TYPE_OPTIONS]
}

/** Prefer the stay_type column. Fall back to a note written before that column existed. */
export function readStayType(record?: { stay_type?: string | null; notes?: string | null } | null): string {
  const direct = (record?.stay_type || '').trim()
  if (direct) return direct
  const match = (record?.notes || '').match(/Stay:\s*(.+)$/m)
  return match ? match[1].trim() : ''
}

export function checkoutFollowsCheckIn(
  checkIn: string,
  checkOut: string,
  stayType?: string | null
): boolean {
  if (!checkIn || !checkOut) return false
  if (isDayTour(stayType)) return checkOut >= checkIn
  return checkOut > checkIn
}

export function checkoutOrderMessage(stayType?: string | null): string {
  if (isDayTour(stayType)) return 'Check-out cannot be before the check-in date.'
  return 'Check-out must be after check-in'
}

export function stayTimesFor(slug?: string | null, stayType?: string | null) {
  if (slug === 'villa-2') return isDayTour(stayType) ? DAY_TOUR_TIMES : OVERNIGHT_TIMES
  return VILLA_1_TIMES
}

export function villaStaySchedules(slug?: string | null): StaySchedule[] {
  if (slug === 'villa-2') {
    return [
      { label: 'Overnight', ...OVERNIGHT_TIMES, note: 'the next morning' },
      { label: 'Day Tour', ...DAY_TOUR_TIMES, note: 'the same day' },
    ]
  }
  return [{ label: '', ...VILLA_1_TIMES }]
}

/** "2:00 PM" or "14:00" → "14:00" for <input type="time">. */
export function toTimeInputValue(value: string | null | undefined): string {
  const raw = (value || '').trim()
  const twentyFour = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/)
  if (twentyFour) {
    const hour = Number(twentyFour[1])
    const minute = Number(twentyFour[2])
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return `${String(hour).padStart(2, '0')}:${twentyFour[2]}`
    }
  }
  const twelve = raw.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i)
  if (!twelve) return ''
  let hour = Number(twelve[1])
  const minute = Number(twelve[2])
  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return ''
  if (/am/i.test(twelve[3]) && hour === 12) hour = 0
  if (/pm/i.test(twelve[3]) && hour !== 12) hour += 12
  return `${String(hour).padStart(2, '0')}:${twelve[2]}`
}

/** "14:05" → "2:05 PM". Leaves an unrecognized value unchanged. */
export function formatTimeLabel(value: string | null | undefined): string {
  const input = toTimeInputValue(value)
  if (!input) return (value || '').trim()
  const [hourText, minute] = input.split(':')
  const hour24 = Number(hourText)
  const suffix = hour24 >= 12 ? 'PM' : 'AM'
  const hour12 = hour24 % 12 || 12
  return `${hour12}:${minute} ${suffix}`
}

type StayTimeField = 'checkIn' | 'checkOut'

function usualTime(field: StayTimeField, slug?: string | null, stayType?: string | null): string {
  return stayTimesFor(slug, stayType)[field]
}

export function defaultCheckInTimeValue(slug?: string | null, stayType?: string | null): string {
  return toTimeInputValue(usualTime('checkIn', slug, stayType))
}

export function defaultCheckOutTimeValue(slug?: string | null, stayType?: string | null): string {
  return toTimeInputValue(usualTime('checkOut', slug, stayType))
}

function resolveTime(
  custom: string | null | undefined,
  field: StayTimeField,
  slug?: string | null,
  stayType?: string | null
): string {
  const formatted = formatTimeLabel(custom)
  if (formatted) return formatted
  return usualTime(field, slug, stayType)
}

/** Saved arrival time, or the villa's usual time when none was set. */
export function resolveCheckInTime(
  custom: string | null | undefined,
  slug?: string | null,
  stayType?: string | null
): string {
  return resolveTime(custom, 'checkIn', slug, stayType)
}

/** Saved departure time, or the villa's usual time when none was set. */
export function resolveCheckOutTime(
  custom: string | null | undefined,
  slug?: string | null,
  stayType?: string | null
): string {
  return resolveTime(custom, 'checkOut', slug, stayType)
}

function nextTimeValue(
  currentTime: string,
  field: StayTimeField,
  previousStayType: string | null | undefined,
  nextStayType: string | null | undefined,
  slug?: string | null
): string {
  const previousDefault = toTimeInputValue(usualTime(field, slug, previousStayType))
  const nextDefault = toTimeInputValue(usualTime(field, slug, nextStayType))
  const current = (currentTime || '').trim()
  if (!current || current === previousDefault) return nextDefault
  return current
}

/**
 * Keep a custom arrival time when the stay type changes.
 * A blank time, or a time that still matches the previous usual arrival, follows the new stay type.
 */
export function nextCheckInTimeValue(
  currentTime: string,
  previousStayType: string | null | undefined,
  nextStayType: string | null | undefined,
  slug?: string | null
): string {
  return nextTimeValue(currentTime, 'checkIn', previousStayType, nextStayType, slug)
}

/** Same rule as nextCheckInTimeValue, for the departure time. */
export function nextCheckOutTimeValue(
  currentTime: string,
  previousStayType: string | null | undefined,
  nextStayType: string | null | undefined,
  slug?: string | null
): string {
  return nextTimeValue(currentTime, 'checkOut', previousStayType, nextStayType, slug)
}
