'use client'
import { useEffect, useState, FormEvent, ChangeEvent } from 'react'
import { supabase } from '../../lib/supabaseClient'
import AuthGuard from '../../components/AuthGuard'
import { useProperty } from '../../components/PropertyProvider'
import { Database } from '../../lib/database.types'
import { calculateTotalPrice, extraPaxLabel, guestLimit } from '../../lib/pricing'
import {
  findOverlappingReservations,
  formatOverlapError,
  isOccupyingStatus
} from '../../lib/reservationOverlap'
import { checkInPreferenceOptions } from '../../lib/checkInPreference'
import ActivityHistory from '../../components/ActivityHistory'
import {
  describeEdits,
  formatStayRange,
  logActivity,
  reservationChanges,
  warnIfActivityFailed,
} from '../../lib/activityLog'
import {
  checkoutFollowsCheckIn,
  checkoutOrderMessage,
  defaultCheckInTimeValue,
  defaultCheckOutTimeValue,
  nextCheckInTimeValue,
  nextCheckOutTimeValue,
  resolveCheckInTime,
  resolveCheckOutTime,
  stayTimesFor,
  stayTypeLabel,
  stayTypeOptions,
  toTimeInputValue,
} from '../../lib/stayType'

type Reservation = Database['public']['Tables']['reservations']['Row']
type NewReservation = Database['public']['Tables']['reservations']['Insert']

const getLocalToday = () => {
  const d = new Date()
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().split('T')[0]
}

export default function Reservations() {
  const { currentProperty } = useProperty()
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [pax, setPax] = useState<number>(2)
  const [activeTab, setActiveTab] = useState<'incoming' | 'done' | 'cancelled'>('incoming')
  const [formData, setFormData] = useState<Omit<NewReservation, 'id' | 'created_at' | 'user_id' | 'property_id'>>({
    guest_name: '',
    check_in: '',
    check_out: '',
    total_price: 2500,
    status: 'confirmed',
    notes: '',
    contact_number: '',
    check_in_preference: '',
    stay_type: '',
    check_in_time: '',
    check_out_time: ''
  })

  const today = getLocalToday()

  const defaultTotalPrice = currentProperty?.base_price ?? 2500

  const resetForm = () => {
    setFormData({
      guest_name: '',
      check_in: '',
      check_out: '',
      total_price: defaultTotalPrice,
      status: 'confirmed',
      notes: '',
      contact_number: '',
      check_in_preference: '',
      stay_type: '',
      check_in_time: '',
      check_out_time: ''
    })
    setPax(currentProperty?.included_pax ?? 2)
  }

  const incomingReservations = reservations
    .filter(res => res.status !== 'cancelled' && res.check_out >= today)
    .sort((a, b) => new Date(a.check_in).getTime() - new Date(b.check_in).getTime()) // Closest first

  const doneReservations = reservations
    .filter(res => res.status !== 'cancelled' && res.check_out < today)
    .sort((a, b) => new Date(b.check_in).getTime() - new Date(a.check_in).getTime()) // Most recent past first
    
  const cancelledReservations = reservations
    .filter(res => res.status === 'cancelled')
    .sort((a, b) => new Date(b.check_in).getTime() - new Date(a.check_in).getTime()) // Most recent first
  
  const displayedReservations = 
    activeTab === 'incoming' ? incomingReservations : 
    activeTab === 'done' ? doneReservations : 
    cancelledReservations

  useEffect(() => {
    if (currentProperty) {
      fetchReservations()
    }
  }, [currentProperty])

  const fetchReservations = async () => {
    if (!currentProperty) return
    try {
      setLoading(true)
      const { data, error } = await supabase
        .from('reservations')
        .select('*')
        .eq('property_id', currentProperty.id)
        .order('check_in', { ascending: false })
      
      if (error) throw error
      setReservations(data || [])
    } catch (error) {
      console.error('Error fetching reservations:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault()
    if (!currentProperty) return
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('No user')

      // Validate dates only for new reservations
      if (!editingId) {
        const today = getLocalToday()
        if (formData.check_in < today) {
          throw new Error('Check-in date cannot be in the past')
        }
        if (!checkoutFollowsCheckIn(formData.check_in, formData.check_out, formData.stay_type)) {
          throw new Error(checkoutOrderMessage(formData.stay_type))
        }
      }

      const paxLimit = guestLimit(currentProperty)
      if (!Number.isInteger(pax) || pax < 1 || (paxLimit != null && pax > paxLimit)) {
        throw new Error(paxLimit == null ? 'Enter at least 1 guest' : `Guests cannot exceed ${paxLimit}`)
      }

      if (isOccupyingStatus(formData.status)) {
        const { data: existing, error: conflictError } = await supabase
          .from('reservations')
          .select('id, guest_name, check_in, check_out, status')
          .eq('property_id', currentProperty.id)
          .in('status', ['confirmed', 'reserved'])

        if (conflictError) throw conflictError
        const conflicts = findOverlappingReservations(
          existing || [],
          formData.check_in,
          formData.check_out,
          editingId
        )
        if (conflicts.length > 0) {
          throw new Error(formatOverlapError(conflicts))
        }
      }

      const newReservation: NewReservation = {
        ...formData,
        pax,
        contact_number: (formData.contact_number || '').trim() || null,
        check_in_preference: (formData.check_in_preference || '').trim() || null,
        stay_type: (formData.stay_type || '').trim() || null,
        check_in_time:
          (formData.check_in_time || '').trim() ||
          defaultCheckInTimeValue(currentProperty.slug, formData.stay_type) ||
          null,
        check_out_time:
          (formData.check_out_time || '').trim() ||
          defaultCheckOutTimeValue(currentProperty.slug, formData.stay_type) ||
          null,
        user_id: user.id,
        property_id: currentProperty.id,
        status: formData.status as Database['public']['Tables']['reservations']['Row']['status']
      }

      const previous = editingId ? reservations.find(item => item.id === editingId) : undefined
      const guestName = newReservation.guest_name.trim()
      const stayRange = formatStayRange(newReservation.check_in, newReservation.check_out)

      if (editingId) {
        const { error: updateError } = await supabase
          .from('reservations')
          .update(newReservation)
          .eq('id', editingId)
        if (updateError) throw updateError

        const changes = previous
          ? reservationChanges(previous, newReservation, currentProperty.slug)
          : []
        if (!previous || changes.length > 0) {
          const logged = await logActivity({
            propertyId: currentProperty.id,
            action: 'reservation.updated',
            entityType: 'reservation',
            entityId: editingId,
            summary: changes.length
              ? `You changed ${previous?.guest_name || guestName}: ${describeEdits(changes)}`
              : `You updated the reservation for ${guestName}`,
            changes,
          })
          warnIfActivityFailed(logged)
        }
      } else {
        const { data: created, error: insertError } = await supabase
          .from('reservations')
          .insert([newReservation])
          .select('id')
          .single()
        if (insertError) throw insertError

        const logged = await logActivity({
          propertyId: currentProperty.id,
          action: 'reservation.created',
          entityType: 'reservation',
          entityId: created.id,
          summary: `You added a reservation for ${guestName}, ${stayRange}`,
        })
        warnIfActivityFailed(logged)
      }
      
      setShowForm(false)
      setEditingId(null)
      resetForm()
      fetchReservations()
    } catch (error: any) {
      const message = String(error?.message || error)
      if (/check_out_time/i.test(message)) {
        alert('Check-out time is not in the database yet. In the Supabase SQL Editor, run supabase/migrations/010_check_out_time.sql, then save again.')
        return
      }
      if (/check_in_time/i.test(message)) {
        alert('Check-in time is not in the database yet. In the Supabase SQL Editor, run supabase/migrations/009_check_in_time.sql, then save again.')
        return
      }
      alert('Error saving reservation: ' + message)
    }
  }

  const handleEdit = (reservation: Reservation) => {
    setEditingId(reservation.id)
    setFormData({
      guest_name: reservation.guest_name,
      check_in: reservation.check_in,
      check_out: reservation.check_out,
      total_price: reservation.total_price,
      status: reservation.status,
      notes: reservation.notes,
      contact_number: reservation.contact_number || '',
      check_in_preference: reservation.check_in_preference || '',
      stay_type: reservation.stay_type || '',
      check_in_time: toTimeInputValue(reservation.check_in_time),
      check_out_time: toTimeInputValue(reservation.check_out_time)
    })
    setPax(reservation.pax ?? 2)
    setShowForm(true)
  }

  const handleDelete = async (id: string) => {
    if (!window.confirm('Are you sure you want to delete this reservation?')) return
    const existing = reservations.find(item => item.id === id)
    try {
      const { error } = await supabase.from('reservations').delete().eq('id', id)
      if (error) throw error
      if (currentProperty) {
        const guestName = existing?.guest_name?.trim() || 'a guest'
        const stayRange = existing
          ? formatStayRange(existing.check_in, existing.check_out)
          : ''
        const logged = await logActivity({
          propertyId: currentProperty.id,
          action: 'reservation.deleted',
          entityType: 'reservation',
          entityId: id,
          summary: stayRange
            ? `You deleted the reservation for ${guestName}, ${stayRange}`
            : `You deleted the reservation for ${guestName}`,
        })
        warnIfActivityFailed(logged)
      }
      fetchReservations()
    } catch (error: any) {
      alert('Error deleting: ' + error.message)
    }
  }

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const name = e.target.name
    const value = name === 'total_price' ? Number(e.target.value) : e.target.value
    
    setFormData(prev => {
      const newData = { ...prev, [name]: value }
      
      if (name === 'check_in' || name === 'check_out') {
        const startStr = name === 'check_in' ? value as string : prev.check_in
        const endStr = name === 'check_out' ? value as string : prev.check_out
        
        if (startStr && endStr && currentProperty) {
          newData.total_price = calculateTotalPrice(startStr, endStr, pax, currentProperty)
        }
      }
      if (name === 'stay_type') {
        newData.check_in_time = nextCheckInTimeValue(
          prev.check_in_time || '',
          prev.stay_type,
          value as string,
          currentProperty?.slug
        )
        newData.check_out_time = nextCheckOutTimeValue(
          prev.check_out_time || '',
          prev.stay_type,
          value as string,
          currentProperty?.slug
        )
      }
      return newData
    })
  }

  const handleExportCSV = () => {
    if (displayedReservations.length === 0) return

    const headers = ['Guest Name', 'Contact Number', 'Check In', 'Check-in Time', 'Check Out', 'Check-out Time', 'Stay Type', 'Check-in Preference', 'Pax', 'Total Price', 'Status', 'Notes']
    
    const csvRows = [headers.join(',')]
    
    displayedReservations.forEach(res => {
      const row = [
        `"${(res.guest_name || '').replace(/"/g, '""')}"`,
        `"${(res.contact_number || '').replace(/"/g, '""')}"`,
        `"${res.check_in || ''}"`,
        `"${resolveCheckInTime(res.check_in_time, currentProperty?.slug, res.stay_type).replace(/"/g, '""')}"`,
        `"${res.check_out || ''}"`,
        `"${resolveCheckOutTime(res.check_out_time, currentProperty?.slug, res.stay_type).replace(/"/g, '""')}"`,
        `"${stayTypeLabel(res.stay_type).replace(/"/g, '""')}"`,
        `"${(res.check_in_preference || '').replace(/"/g, '""')}"`,
        res.pax ?? 2,
        res.total_price || 0,
        `"${res.status || ''}"`,
        `"${(res.notes || '').replace(/"/g, '""')}"`
      ]
      csvRows.push(row.join(','))
    })
    
    const csvContent = csvRows.join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const link = document.createElement('a')
    const url = URL.createObjectURL(blob)
    
    link.setAttribute('href', url)
    link.setAttribute('download', `${activeTab}_reservations_export_${getLocalToday()}.csv`)
    link.style.visibility = 'hidden'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const dateConflict = isOccupyingStatus(formData.status)
    ? findOverlappingReservations(
        reservations,
        formData.check_in,
        formData.check_out,
        editingId
      )[0]
    : undefined

  const handlePaxChange = (e: ChangeEvent<HTMLSelectElement | HTMLInputElement>) => {
    const newPax = Number(e.target.value)
    setPax(newPax)
    
    setFormData(prev => {
      if (prev.check_in && prev.check_out && currentProperty) {
        return {
          ...prev,
          total_price: calculateTotalPrice(prev.check_in, prev.check_out, newPax, currentProperty)
        }
      }
      if (currentProperty) {
        return { ...prev, total_price: calculateTotalPrice(prev.check_in || today, prev.check_out || today, newPax, currentProperty) }
      }
      return prev
    })
  }

  return (
    <AuthGuard>
      <div>
        <div className="page-header">
          <h1>Reservations{currentProperty ? ` — ${currentProperty.name}` : ''}</h1>
          <div style={{ display: 'flex', gap: '1rem' }}>
            <button 
              className="btn-primary" 
              onClick={handleExportCSV} 
              disabled={displayedReservations.length === 0 || loading}
              style={{ backgroundColor: 'var(--success-color, #10b981)', borderColor: 'var(--success-color, #10b981)' }}
            >
              Export CSV
            </button>
            <button className="btn-primary" onClick={() => {
              setShowForm(!showForm)
              if (showForm) {
                setEditingId(null)
                resetForm()
              }
            }}>
              {showForm ? 'Cancel' : '+ New Reservation'}
            </button>
          </div>
        </div>

        {showForm && (
          <div className="card">
            <h3>{editingId ? 'Edit Reservation' : 'New Reservation'}</h3>
            <form onSubmit={handleCreate}>
              <div className="grid-3">
                <label className="field">
                  <span className="field-label">Guest name</span>
                  <input name="guest_name" placeholder="Guest Name" value={formData.guest_name} onChange={handleChange} className="input-field" required />
                </label>
                <div className="field">
                  <span className="field-label">Check-in</span>
                  <div className="date-time-inputs">
                    <input name="check_in" type="date" min={editingId ? undefined : today} aria-label="Check-in date" value={formData.check_in} onChange={handleChange} className="input-field" required />
                    <input
                      name="check_in_time"
                      type="time"
                      step={60}
                      aria-label="Check-in time"
                      value={formData.check_in_time || defaultCheckInTimeValue(currentProperty?.slug, formData.stay_type)}
                      onChange={handleChange}
                      className="input-field"
                      required
                    />
                  </div>
                  <span className="field-hint">
                    Usual arrival is {stayTimesFor(currentProperty?.slug, formData.stay_type).checkIn}. Change the date or time if this guest is arriving differently.
                  </span>
                </div>
                <div className="field">
                  <span className="field-label">Check-out</span>
                  <div className="date-time-inputs">
                    <input name="check_out" type="date" min={editingId ? undefined : (formData.check_in || today)} aria-label="Check-out date" value={formData.check_out} onChange={handleChange} className="input-field" required />
                    <input
                      name="check_out_time"
                      type="time"
                      step={60}
                      aria-label="Check-out time"
                      value={formData.check_out_time || defaultCheckOutTimeValue(currentProperty?.slug, formData.stay_type)}
                      onChange={handleChange}
                      className="input-field"
                      required
                    />
                  </div>
                  <span className="field-hint">
                    Usual departure is {stayTimesFor(currentProperty?.slug, formData.stay_type).checkOut}. Change the date or time if this guest is leaving differently.
                  </span>
                </div>
                {guestLimit(currentProperty) == null ? (
                  <input
                    name="pax"
                    type="number"
                    min={1}
                    value={pax}
                    onChange={handlePaxChange}
                    className="input-field"
                    required
                  />
                ) : (
                  <select name="pax" value={pax} onChange={handlePaxChange} className="input-field">
                    {Array.from({ length: guestLimit(currentProperty) || 0 }, (_, i) => i + 1).map(n => (
                      <option key={n} value={n}>
                        {n} Pax {currentProperty ? extraPaxLabel(n, currentProperty) : ''}
                      </option>
                    ))}
                  </select>
                )}
                <input name="total_price" type="number" placeholder="Total Price" value={formData.total_price || ''} onChange={handleChange} className="input-field" required />
                <select name="status" value={formData.status} onChange={handleChange} className="input-field">
                  <option value="confirmed">Confirmed</option>
                  <option value="reserved">Reserved</option>
                  <option value="cancelled">Cancelled</option>
                </select>
                <input name="notes" placeholder="Notes (Optional)" value={formData.notes || ''} onChange={handleChange} className="input-field" />
                <input name="contact_number" type="tel" inputMode="tel" placeholder="Contact Number (Optional)" value={formData.contact_number || ''} onChange={handleChange} className="input-field" maxLength={40} />
                <select name="check_in_preference" value={formData.check_in_preference || ''} onChange={handleChange} className="input-field">
                  <option value="">Check-in preference (Optional)</option>
                  {checkInPreferenceOptions(formData.check_in_preference || '').map(option => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
                {(currentProperty?.slug === 'villa-2' || formData.stay_type) && (
                  <select name="stay_type" value={formData.stay_type || ''} onChange={handleChange} className="input-field">
                    <option value="">Type of stay (Optional)</option>
                    {stayTypeOptions(formData.stay_type || '').map(option => (
                      <option key={option} value={option}>{stayTypeLabel(option)}</option>
                    ))}
                  </select>
                )}
              </div>
              {dateConflict && (
                <p style={{ color: 'var(--danger)', margin: '0 0 0.75rem', fontSize: '0.9rem' }}>
                  {formatOverlapError([dateConflict])}
                </p>
              )}
              <button
                type="submit"
                className="btn-primary"
                style={{ marginTop: '1rem' }}
                disabled={!!dateConflict}
              >
                {editingId ? 'Update' : 'Save'} Reservation
              </button>
            </form>
            {editingId && (
              <ActivityHistory entityType="reservation" entityId={editingId} />
            )}
          </div>
        )}

        {loading ? <p>Loading...</p> : (
          <>
            <div style={{ display: 'flex', gap: '1.5rem', marginBottom: '1rem', borderBottom: '1px solid var(--border-color, #e2e8f0)' }}>
              <button 
                onClick={() => setActiveTab('incoming')}
                style={{ 
                  background: 'none', 
                  border: 'none', 
                  fontSize: '1rem', 
                  fontWeight: activeTab === 'incoming' ? '600' : '400',
                  color: activeTab === 'incoming' ? 'var(--primary-color, #4f46e5)' : 'var(--text-muted, #64748b)',
                  borderBottom: activeTab === 'incoming' ? '2px solid var(--primary-color, #4f46e5)' : '2px solid transparent',
                  padding: '0.5rem 0',
                  cursor: 'pointer',
                  marginBottom: '-1px'
                }}
              >
                Incoming ({incomingReservations.length})
              </button>
              <button 
                onClick={() => setActiveTab('done')}
                style={{ 
                  background: 'none', 
                  border: 'none', 
                  fontSize: '1rem', 
                  fontWeight: activeTab === 'done' ? '600' : '400',
                  color: activeTab === 'done' ? 'var(--primary-color, #4f46e5)' : 'var(--text-muted, #64748b)',
                  borderBottom: activeTab === 'done' ? '2px solid var(--primary-color, #4f46e5)' : '2px solid transparent',
                  padding: '0.5rem 0',
                  cursor: 'pointer',
                  marginBottom: '-1px'
                }}
              >
                Done ({doneReservations.length})
              </button>
              <button 
                onClick={() => setActiveTab('cancelled')}
                style={{ 
                  background: 'none', 
                  border: 'none', 
                  fontSize: '1rem', 
                  fontWeight: activeTab === 'cancelled' ? '600' : '400',
                  color: activeTab === 'cancelled' ? 'var(--primary-color, #4f46e5)' : 'var(--text-muted, #64748b)',
                  borderBottom: activeTab === 'cancelled' ? '2px solid var(--primary-color, #4f46e5)' : '2px solid transparent',
                  padding: '0.5rem 0',
                  cursor: 'pointer',
                  marginBottom: '-1px'
                }}
              >
                Cancelled ({cancelledReservations.length})
              </button>
            </div>
            <div className="card table-container">
              <table>
                <thead>
                  <tr>
                    <th>Guest</th>
                    <th>Dates</th>
                    <th>Pax</th>
                    <th>Status</th>
                    <th>Price</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedReservations.length === 0 ? (
                    <tr><td colSpan={6} style={{ textAlign: 'center' }}>No {activeTab} reservations found.</td></tr>
                  ) : displayedReservations.map(res => (
                  <tr key={res.id}>
                    <td>
                      <div style={{ fontWeight: '500' }}>{res.guest_name}</div>
                      {res.contact_number && (
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>{res.contact_number}</div>
                      )}
                      {res.check_in_preference && (
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Check-in: {res.check_in_preference}</div>
                      )}
                      {res.stay_type && (
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>{stayTypeLabel(res.stay_type)}</div>
                      )}
                      <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>{res.notes}</div>
                    </td>
                    <td>
                      {new Date(res.check_in).toLocaleDateString('en-US', { month: 'long', day: '2-digit', year: 'numeric' })}
                      <span style={{ color: 'var(--text-muted)' }}>
                        {' '}{resolveCheckInTime(res.check_in_time, currentProperty?.slug, res.stay_type)}
                      </span>
                      <span style={{ color: 'var(--text-muted)', margin: '0 0.25rem' }}>to</span> 
                      {new Date(res.check_out).toLocaleDateString('en-US', { month: 'long', day: '2-digit', year: 'numeric' })}
                      <span style={{ color: 'var(--text-muted)' }}>
                        {' '}{resolveCheckOutTime(res.check_out_time, currentProperty?.slug, res.stay_type)}
                      </span>
                    </td>
                    <td style={{ textAlign: 'center' }}>{res.pax ?? 2}</td>
                    <td>
                      <span className={`status-badge status-${res.status}`}>
                        {res.status}
                      </span>
                    </td>
                    <td style={{ fontWeight: '500' }}>₱{res.total_price}</td>
                    <td>
                      <button className="btn-primary" style={{ marginRight: '0.5rem', padding: '0.25rem 0.5rem', fontSize: '0.875rem' }} onClick={() => handleEdit(res)}>Edit</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>
    </AuthGuard>
  )
}
