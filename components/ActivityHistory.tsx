'use client'

import { useEffect, useState } from 'react'
import { format, parseISO } from 'date-fns'
import { supabase } from '../lib/supabaseClient'
import { Database } from '../lib/database.types'
import { actionLabel, ActivityEntityType, isMissingActivityTable } from '../lib/activityLog'

type ActivityLog = Database['public']['Tables']['activity_logs']['Row']

export default function ActivityHistory({
  entityType,
  entityId,
}: {
  entityType: ActivityEntityType
  entityId: string
}) {
  const [rows, setRows] = useState<ActivityLog[]>([])
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setUnavailable(false)
      const { data, error } = await supabase
        .from('activity_logs')
        .select('*')
        .or(
          `and(entity_type.eq.${entityType},entity_id.eq.${entityId}),and(related_type.eq.${entityType},related_id.eq.${entityId})`
        )
        .order('created_at', { ascending: true })

      if (cancelled) return
      if (error) {
        console.error('Error fetching activity history:', error)
        setRows([])
        setUnavailable(isMissingActivityTable(error.message))
      } else {
        setRows(data || [])
      }
      setLoading(false)
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [entityType, entityId])

  return (
    <div style={{ marginTop: '1.25rem' }}>
      <h4 style={{ margin: '0 0 0.25rem' }}>History</h4>
      {loading ? (
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>Loading history...</p>
      ) : unavailable ? (
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>
          Activity history is unavailable until supabase/migrations/011_activity_logs.sql has been run.
        </p>
      ) : rows.length === 0 ? (
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>No activity yet.</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {rows.map(row => (
            <li key={row.id} style={{ padding: '0.65rem 0', borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'baseline', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 600 }}>{actionLabel(row.action)}</span>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                  {format(parseISO(row.created_at), 'MMM d, yyyy, h:mm a')} · {row.actor_name}
                </span>
              </div>
              <div style={{ marginTop: '0.2rem' }}>{row.summary}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
