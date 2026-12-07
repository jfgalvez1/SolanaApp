'use client'
import { useCallback, useEffect, useState, FormEvent, ChangeEvent } from 'react'
import { supabase } from '../../lib/supabaseClient'
import AuthGuard from '../../components/AuthGuard'
import { useProperty } from '../../components/PropertyProvider'
import { Database } from '../../lib/database.types'
import { calculateTotalPrice, extraPaxLabel, guestLimit } from '../../lib/pricing'
import {
  findOverlappingReservations,
  formatOverlapError,
  isOccupyingStatus,
} from '../../lib/reservationOverlap'
import { checkInPreferenceOptions } from '../../lib/checkInPreference'
import {
  checkoutFollowsCheckIn,
  checkoutOrderMessage,
  defaultCheckInTimeValue,
  defaultCheckOutTimeValue,
  nextCheckInTimeValue,
  nextCheckOutTimeValue,
  readStayType,
  resolveCheckInTime,
  resolveCheckOutTime,
  stayTimesFor,
  stayTypeLabel,
  stayTypeOptions,
  toTimeInputValue,
} from '../../lib/stayType'
import { useBookingRequestAlerts } from '../../components/BookingRequestAlerts'
import ActivityHistory from '../../components/ActivityHistory'
import { logActivity, warnIfActivityFailed } from '../../lib/activityLog'

type BookingRequest = Database['public']['Tables']['booking_requests']['Row']
type Reservation = Database['public']['Tables']['reservations']['Row']

type EditForm = {
  guest_name: string
  check_in: string
  check_out: string
  pax: number
  suggested_price: number
  status: 'confirmed' | 'reserved'
  notes: string
  contact_number: string
  check_in_preference: string
  stay_type: string
  check_in_time: string
  check_out_time: string
}

const emptyEdit = (): EditForm => ({
  guest_name: '',
  check_in: '',
  check_out: '',
  pax: 2,
  suggested_price: 0,
  status: 'confirmed',
  notes: '',
  contact_number: '',
  check_in_preference: '',
  stay_type: '',
  check_in_time: '',
  check_out_time: '',
})

export default function BookingRequestsPage() {
  const { properties, currentProperty, setCurrentProperty } = useProperty()
  const { villaPending, freshIds, refreshToken } = useBookingRequestAlerts()
  const [requests, setRequests] = useState<BookingRequest[]>([])
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<'pending' | 'approved' | 'rejected'>('pending')
  const [editing, setEditing] = useState<BookingRequest | null>(null)
  const [form, setForm] = useState<EditForm>(emptyEdit())
  const [saving, setSaving] = useState(false)

  const fetchData = useCallback(async (silent = false) => {
    if (!currentProperty) return
    try {
      if (!silent) setLoading(true)
      const [reqRes, resRes] = await Promise.all([
        supabase
          .from('booking_requests')
          .select('*')
          .eq('property_id', currentProperty.id)
          .order('created_at', { ascending: false }),
        supabase
          .from('reservations')
          .select('*')
          .eq('property_id', currentProperty.id)
          .in('status', ['confirmed', 'reserved']),
      ])
      if (reqRes.error) throw reqRes.error
      if (resRes.error) throw resRes.error
      setRequests(reqRes.data || [])
      setReservations(resRes.data || [])
    } catch (error) {
      console.error('Error fetching booking requests:', error)
    } finally {
      setLoading(false)
    }
  }, [currentProperty])

  useEffect(() => {
    void fetchData()
  }, [fetchData])

  useEffect(() => {
    if (refreshToken > 0) {
      setActiveTab('pending')
      void fetchData(true)
    }
  }, [refreshToken, fetchData])

  const pending = requests.filter(r => r.status === 'pending')
  const elsewhere = villaPending.filter(item => item.propertyId !== currentProperty?.id)
  const approved = requests.filter(r => r.status === 'approved')
  const rejected = requests.filter(r => r.status === 'rejected')
  const displayed =
    activeTab === 'pending' ? pending : activeTab === 'approved' ? approved : rejected

  const openReview = (req: BookingRequest) => {
    setEditing(req)
    setForm({
      guest_name: req.guest_name,
      check_in: req.check_in,
      check_out: req.check_out,
      pax: req.pax,
      suggested_price: Number(req.suggested_price) || 0,
      status: 'confirmed',
      notes: req.notes || '',
      contact_number: req.contact_number || '',
      check_in_preference: req.check_in_preference || '',
      stay_type: readStayType(req),
      check_in_time: toTimeInputValue(req.check_in_time),
      check_out_time: toTimeInputValue(req.check_out_time),
    })
  }

  const closeReview = () => {
    setEditing(null)
    setForm(emptyEdit())
  }

  const liveConflicts =
    editing && form.check_in && form.check_out && isOccupyingStatus(form.status)
      ? findOverlappingReservations(reservations, form.check_in, form.check_out)
      : []

  const handleFormChange = (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target
    setForm(prev => {
      const next = {
        ...prev,
        [name]:
          name === 'pax' || name === 'suggested_price' ? Number(value) : value,
      } as EditForm

      if (
        currentProperty &&
        (name === 'check_in' || name === 'check_out' || name === 'pax')
      ) {
        const checkIn = name === 'check_in' ? (value as string) : prev.check_in
        const checkOut = name === 'check_out' ? (value as string) : prev.check_out
        const pax = name === 'pax' ? Number(value) : prev.pax
        if (checkIn && checkOut) {
          next.suggested_price = calculateTotalPrice(
            checkIn,
            checkOut,
            pax,
            currentProperty
          )
        }
      }
      if (name === 'stay_type') {
        next.check_in_time = nextCheckInTimeValue(
          prev.check_in_time,
          prev.stay_type,
          value,
          currentProperty?.slug
        )
        next.check_out_time = nextCheckOutTimeValue(
          prev.check_out_time,
          prev.stay_type,
          value,
          currentProperty?.slug
        )
      }
      return next
    })
  }

  const handleApprove = async (e: FormEvent) => {
    e.preventDefault()
    if (!editing || !currentProperty) return
    if (liveConflicts.length > 0) {
      alert(formatOverlapError(liveConflicts))
      return
    }
    if (!checkoutFollowsCheckIn(form.check_in, form.check_out, form.stay_type)) {
      alert(checkoutOrderMessage(form.stay_type))
      return
    }
    const paxLimit = guestLimit(currentProperty)
    if (!Number.isInteger(form.pax) || form.pax < 1 || (paxLimit != null && form.pax > paxLimit)) {
      alert(paxLimit == null ? 'Enter at least 1 guest' : `Guests cannot exceed ${paxLimit}`)
      return
    }

    const checkInTime =
      form.check_in_time.trim() ||
      defaultCheckInTimeValue(currentProperty.slug, form.stay_type) ||
      null
    const checkOutTime =
      form.check_out_time.trim() ||
      defaultCheckOutTimeValue(currentProperty.slug, form.stay_type) ||
      null

    setSaving(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('Not signed in')

      const { data: reservation, error: insertError } = await supabase
        .from('reservations')
        .insert([
          {
            user_id: user.id,
            property_id: currentProperty.id,
            guest_name: form.guest_name.trim(),
            check_in: form.check_in,
            check_out: form.check_out,
            pax: form.pax,
            total_price: form.suggested_price,
            status: form.status,
            notes: form.notes || 'Approved from booking request',
            contact_number: form.contact_number.trim() || null,
            check_in_preference: form.check_in_preference.trim() || null,
            stay_type: form.stay_type.trim() || null,
            check_in_time: checkInTime,
            check_out_time: checkOutTime,
          },
        ])
        .select('id')
        .single()

      if (insertError) throw insertError

      const { error: updateError } = await supabase
        .from('booking_requests')
        .update({
          status: 'approved',
          guest_name: form.guest_name.trim(),
          check_in: form.check_in,
          check_out: form.check_out,
          pax: form.pax,
          suggested_price: form.suggested_price,
          notes: form.notes,
          contact_number: form.contact_number.trim() || null,
          check_in_preference: form.check_in_preference.trim() || null,
          stay_type: form.stay_type.trim() || null,
          check_in_time: checkInTime,
          check_out_time: checkOutTime,
          reservation_id: reservation.id,
          reviewed_at: new Date().toISOString(),
          overlap_warning: null,
        })
        .eq('id', editing.id)

      if (updateError) throw updateError

      const logged = await logActivity({
        propertyId: currentProperty.id,
        action: 'booking_request.approved',
        entityType: 'booking_request',
        entityId: editing.id,
        relatedType: 'reservation',
        relatedId: reservation.id,
        summary: `You approved ${form.guest_name.trim()} and created a ${form.status} reservation`,
      })
      warnIfActivityFailed(logged)

      closeReview()
      fetchData()
    } catch (error: any) {
      const message = String(error?.message || error)
      if (/check_out_time/i.test(message)) {
        alert('Check-out time is not in the database yet. In the Supabase SQL Editor, run supabase/migrations/010_check_out_time.sql, then approve again.')
        return
      }
      if (/check_in_time/i.test(message)) {
        alert('Check-in time is not in the database yet. In the Supabase SQL Editor, run supabase/migrations/009_check_in_time.sql, then approve again.')
        return
      }
      alert('Could not approve: ' + message)
    } finally {
      setSaving(false)
    }
  }

  const handleReject = async (req: BookingRequest) => {
    if (!window.confirm(`Reject booking request for ${req.guest_name}?`)) return
    try {
      const { error } = await supabase
        .from('booking_requests')
        .update({
          status: 'rejected',
          reviewed_at: new Date().toISOString(),
        })
        .eq('id', req.id)
      if (error) throw error
      const logged = await logActivity({
        propertyId: req.property_id,
        action: 'booking_request.rejected',
        entityType: 'booking_request',
        entityId: req.id,
        summary: `You rejected ${req.guest_name}`,
      })
      warnIfActivityFailed(logged)
      if (editing?.id === req.id) closeReview()
      fetchData()
    } catch (error: any) {
      alert('Could not reject: ' + error.message)
    }
  }

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })

  const tabStyle = (tab: typeof activeTab) => ({
    background: 'none' as const,
    border: 'none' as const,
    fontSize: '1rem',
    fontWeight: activeTab === tab ? '600' : '400',
    color: activeTab === tab ? 'var(--primary-color, #4f46e5)' : 'var(--text-muted, #64748b)',
    borderBottom:
      activeTab === tab
        ? '2px solid var(--primary-color, #4f46e5)'
        : '2px solid transparent',
    padding: '0.5rem 0',
    cursor: 'pointer',
    marginBottom: '-1px',
  })

  return (
    <AuthGuard>
      <div>
        <div className="page-header">
          <h1>
            Booking Requests
            {currentProperty ? ` — ${currentProperty.name}` : ''}
          </h1>
        </div>

        <p style={{ color: 'var(--text-muted)', marginTop: 0 }}>
          Google Form submissions land here first. Approve to add them to Reservations,
          or reject to discard.
        </p>

        {elsewhere.map(item => (
          <div
            key={item.propertyId}
            style={{
              background: '#fef3c7',
              color: '#92400e',
              padding: '0.75rem 1rem',
              borderRadius: '8px',
              marginBottom: '1rem',
              display: 'flex',
              justifyContent: 'space-between',
              gap: '0.75rem',
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <span>
              {item.propertyName} has {item.count} pending {item.count === 1 ? 'request' : 'requests'}.
            </span>
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                const property = properties.find(entry => entry.id === item.propertyId)
                if (property) setCurrentProperty(property)
              }}
            >
              Switch to {item.propertyName}
            </button>
          </div>
        ))}

        {editing && (
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Review &amp; approve</h3>
            {editing.overlap_warning && (
              <p style={{ color: 'var(--danger)', marginTop: 0 }}>
                {editing.overlap_warning}
              </p>
            )}
            <form onSubmit={handleApprove}>
              <div className="grid-3">
                <label className="field">
                  <span className="field-label">Guest name</span>
                  <input
                    name="guest_name"
                    className="input-field"
                    value={form.guest_name}
                    onChange={handleFormChange}
                    placeholder="Guest name"
                    required
                  />
                </label>
                <div className="field">
                  <span className="field-label">Check-in</span>
                  <div className="date-time-inputs">
                    <input
                      name="check_in"
                      type="date"
                      className="input-field"
                      aria-label="Check-in date"
                      value={form.check_in}
                      onChange={handleFormChange}
                      required
                    />
                    <input
                      name="check_in_time"
                      type="time"
                      step={60}
                      className="input-field"
                      aria-label="Check-in time"
                      value={form.check_in_time || defaultCheckInTimeValue(currentProperty?.slug, form.stay_type)}
                      onChange={handleFormChange}
                      required
                    />
                  </div>
                  <span className="field-hint">
                    Usual arrival is {stayTimesFor(currentProperty?.slug, form.stay_type).checkIn}. Change the date or time if this guest is arriving differently.
                  </span>
                </div>
                <div className="field">
                  <span className="field-label">Check-out</span>
                  <div className="date-time-inputs">
                    <input
                      name="check_out"
                      type="date"
                      className="input-field"
                      aria-label="Check-out date"
                      value={form.check_out}
                      onChange={handleFormChange}
                      required
                    />
                    <input
                      name="check_out_time"
                      type="time"
                      step={60}
                      className="input-field"
                      aria-label="Check-out time"
                      value={form.check_out_time || defaultCheckOutTimeValue(currentProperty?.slug, form.stay_type)}
                      onChange={handleFormChange}
                      required
                    />
                  </div>
                  <span className="field-hint">
                    Usual departure is {stayTimesFor(currentProperty?.slug, form.stay_type).checkOut}. Change the date or time if this guest is leaving differently.
                  </span>
                </div>
                {guestLimit(currentProperty) == null ? (
                  <input
                    name="pax"
                    type="number"
                    min={1}
                    className="input-field"
                    value={form.pax}
                    onChange={handleFormChange}
                    required
                  />
                ) : (
                  <select
                    name="pax"
                    className="input-field"
                    value={form.pax}
                    onChange={handleFormChange}
                  >
                    {Array.from({ length: guestLimit(currentProperty) || 0 }, (_, i) => i + 1).map(n => (
                      <option key={n} value={n}>
                        {n} Pax{' '}
                        {currentProperty ? extraPaxLabel(n, currentProperty) : ''}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  name="suggested_price"
                  type="number"
                  className="input-field"
                  value={form.suggested_price}
                  onChange={handleFormChange}
                  required
                />
                <select
                  name="status"
                  className="input-field"
                  value={form.status}
                  onChange={handleFormChange}
                >
                  <option value="confirmed">Confirmed</option>
                  <option value="reserved">Reserved</option>
                </select>
                <input
                  name="notes"
                  className="input-field"
                  value={form.notes}
                  onChange={handleFormChange}
                  placeholder="Notes (optional)"
                />
                <input
                  name="contact_number"
                  type="tel"
                  inputMode="tel"
                  className="input-field"
                  value={form.contact_number}
                  onChange={handleFormChange}
                  placeholder="Contact Number (Optional)"
                  maxLength={40}
                />
                <select
                  name="check_in_preference"
                  className="input-field"
                  value={form.check_in_preference}
                  onChange={handleFormChange}
                >
                  <option value="">Check-in preference (Optional)</option>
                  {checkInPreferenceOptions(form.check_in_preference).map(option => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
                {(currentProperty?.slug === 'villa-2' || form.stay_type) && (
                  <select
                    name="stay_type"
                    className="input-field"
                    value={form.stay_type}
                    onChange={handleFormChange}
                  >
                    <option value="">Type of stay (Optional)</option>
                    {stayTypeOptions(form.stay_type).map(option => (
                      <option key={option} value={option}>
                        {stayTypeLabel(option)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {liveConflicts.length > 0 && (
                <p style={{ color: 'var(--danger)', margin: '0 0 0.75rem' }}>
                  {formatOverlapError(liveConflicts)}
                </p>
              )}
              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={saving || liveConflicts.length > 0}
                >
                  {saving ? 'Saving...' : 'Approve → Reservations'}
                </button>
                <button
                  type="button"
                  className="btn-danger"
                  disabled={saving}
                  onClick={() => handleReject(editing)}
                >
                  Reject
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  style={{
                    backgroundColor: 'transparent',
                    color: 'var(--text-muted)',
                    border: '1px solid var(--border)',
                  }}
                  disabled={saving}
                  onClick={closeReview}
                >
                  Cancel
                </button>
              </div>
            </form>
            <ActivityHistory entityType="booking_request" entityId={editing.id} />
          </div>
        )}

        {loading ? (
          <p>Loading...</p>
        ) : (
          <>
            <div
              style={{
                display: 'flex',
                gap: '1.5rem',
                marginBottom: '1rem',
                borderBottom: '1px solid var(--border-color, #e2e8f0)',
              }}
            >
              <button onClick={() => setActiveTab('pending')} style={tabStyle('pending')}>
                Pending ({pending.length})
              </button>
              <button onClick={() => setActiveTab('approved')} style={tabStyle('approved')}>
                Approved ({approved.length})
              </button>
              <button onClick={() => setActiveTab('rejected')} style={tabStyle('rejected')}>
                Rejected ({rejected.length})
              </button>
            </div>

            <div className="card table-container">
              <table>
                <thead>
                  <tr>
                    <th>Guest</th>
                    <th>Dates</th>
                    <th>Pax</th>
                    <th>Price</th>
                    <th>Submitted</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {displayed.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center' }}>
                        No {activeTab} booking requests.
                      </td>
                    </tr>
                  ) : (
                    displayed.map(req => (
                      <tr key={req.id}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 500 }}>
                            {req.guest_name}
                            {freshIds.includes(req.id) && (
                              <span style={{
                                background: 'var(--primary)',
                                color: '#fff',
                                borderRadius: '999px',
                                fontSize: '0.7rem',
                                fontWeight: 700,
                                padding: '0.1rem 0.45rem',
                              }}>
                                New
                              </span>
                            )}
                          </div>
                          {req.contact_number && (
                            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                              {req.contact_number}
                            </div>
                          )}
                          {req.check_in_preference && (
                            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                              Check-in: {req.check_in_preference}
                            </div>
                          )}
                          {readStayType(req) && (
                            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                              {stayTypeLabel(readStayType(req))}
                            </div>
                          )}
                          {req.overlap_warning && (
                            <div style={{ fontSize: '0.85rem', color: 'var(--danger)' }}>
                              {req.overlap_warning}
                            </div>
                          )}
                        </td>
                        <td>
                          {formatDate(req.check_in)}
                          <span style={{ color: 'var(--text-muted)' }}>
                            {' '}{resolveCheckInTime(req.check_in_time, currentProperty?.slug, readStayType(req))}
                          </span>
                          <span style={{ color: 'var(--text-muted)', margin: '0 0.25rem' }}>
                            to
                          </span>
                          {formatDate(req.check_out)}
                          <span style={{ color: 'var(--text-muted)' }}>
                            {' '}{resolveCheckOutTime(req.check_out_time, currentProperty?.slug, readStayType(req))}
                          </span>
                        </td>
                        <td style={{ textAlign: 'center' }}>{req.pax}</td>
                        <td>₱{Number(req.suggested_price)}</td>
                        <td style={{ fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                          {formatDate(req.created_at)}
                        </td>
                        <td>
                          {req.status === 'pending' ? (
                            <button
                              className="btn-primary"
                              style={{
                                padding: '0.25rem 0.5rem',
                                fontSize: '0.875rem',
                              }}
                              onClick={() => openReview(req)}
                            >
                              Review
                            </button>
                          ) : (
                            <span className={`status-badge status-${req.status === 'approved' ? 'confirmed' : 'cancelled'}`}>
                              {req.status}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </AuthGuard>
  )
}
