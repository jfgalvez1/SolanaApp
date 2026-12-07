'use client'

import { useEffect, useState } from 'react'
import { format, parseISO } from 'date-fns'
import { supabase } from '../../lib/supabaseClient'
import AuthGuard from '../../components/AuthGuard'
import { useProperty } from '../../components/PropertyProvider'
import { Database } from '../../lib/database.types'
import { actionLabel, isMissingActivityTable } from '../../lib/activityLog'

type ActivityLog = Database['public']['Tables']['activity_logs']['Row']
type ActivityFilter = 'all' | 'booking_request' | 'reservation' | 'expense'

const PAGE_SIZE = 50

const FILTERS: { id: ActivityFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'booking_request', label: 'Booking requests' },
  { id: 'reservation', label: 'Reservations' },
  { id: 'expense', label: 'Expenses' },
]

export default function ActivityPage() {
  const { currentProperty } = useProperty()
  const [rows, setRows] = useState<ActivityLog[]>([])
  const [filter, setFilter] = useState<ActivityFilter>('all')
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function load() {
      if (!currentProperty) return
      setLoading(true)
      setUnavailable(false)
      const { data, error } = await fetchPage(currentProperty.id, filter, 0)
      if (cancelled) return
      if (error) {
        console.error('Error fetching activity:', error)
        setRows([])
        setHasMore(false)
        setUnavailable(isMissingActivityTable(error.message))
      } else {
        const batch = data || []
        setRows(batch.slice(0, PAGE_SIZE))
        setHasMore(batch.length > PAGE_SIZE)
      }
      setLoading(false)
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [currentProperty, filter])

  const loadMore = async () => {
    if (!currentProperty || loadingMore) return
    setLoadingMore(true)
    const { data, error } = await fetchPage(currentProperty.id, filter, rows.length)
    if (error) {
      console.error('Error fetching more activity:', error)
      alert('Could not load more activity.')
    } else {
      const batch = data || []
      setRows(current => [...current, ...batch.slice(0, PAGE_SIZE)])
      setHasMore(batch.length > PAGE_SIZE)
    }
    setLoadingMore(false)
  }

  return (
    <AuthGuard>
      <div>
        <div className="page-header">
          <h1>Activity{currentProperty ? ` — ${currentProperty.name}` : ''}</h1>
        </div>
        <p style={{ color: 'var(--text-muted)', marginTop: 0 }}>
          Approvals, reservations, and expenses for this villa, newest first.
        </p>

        <div
          style={{
            display: 'flex',
            gap: '1.5rem',
            marginBottom: '1rem',
            borderBottom: '1px solid var(--border-color, #e2e8f0)',
          }}
        >
          {FILTERS.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              style={{
                background: 'none',
                border: 'none',
                fontSize: '1rem',
                fontWeight: filter === item.id ? '600' : '400',
                color: filter === item.id ? 'var(--primary-color, #4f46e5)' : 'var(--text-muted, #64748b)',
                borderBottom: filter === item.id
                  ? '2px solid var(--primary-color, #4f46e5)'
                  : '2px solid transparent',
                padding: '0.5rem 0',
                cursor: 'pointer',
                marginBottom: '-1px',
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        {loading ? (
          <p>Loading...</p>
        ) : unavailable ? (
          <div className="card">
            <p style={{ margin: 0 }}>
              The activity log is not in the database yet. In the Supabase SQL Editor, run supabase/migrations/011_activity_logs.sql.
            </p>
          </div>
        ) : rows.length === 0 ? (
          <div className="card">
            <p style={{ margin: 0 }}>No activity yet.</p>
          </div>
        ) : (
          <div className="card">
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {rows.map(row => (
                <li key={row.id} style={{ padding: '0.85rem 0', borderBottom: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'baseline', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>{actionLabel(row.action)}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                      {format(parseISO(row.created_at), 'MMM d, yyyy, h:mm a')} · {row.actor_name}
                    </span>
                  </div>
                  <div style={{ marginTop: '0.25rem' }}>{row.summary}</div>
                </li>
              ))}
            </ul>
            {hasMore && (
              <button
                type="button"
                className="btn-primary"
                style={{ marginTop: '1rem' }}
                onClick={() => void loadMore()}
                disabled={loadingMore}
              >
                {loadingMore ? 'Loading...' : 'Load more'}
              </button>
            )}
          </div>
        )}
      </div>
    </AuthGuard>
  )
}

function fetchPage(propertyId: string, filter: ActivityFilter, offset: number) {
  let query = supabase
    .from('activity_logs')
    .select('*')
    .eq('property_id', propertyId)
    .order('created_at', { ascending: false })

  if (filter !== 'all') {
    query = query.like('action', `${filter}.%`)
  }

  return query.range(offset, offset + PAGE_SIZE)
}
