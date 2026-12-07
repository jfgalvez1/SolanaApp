'use client'
import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../components/AuthProvider'
import { useProperty } from '../components/PropertyProvider'
import AuthGuard from '../components/AuthGuard'
import Calendar from '../components/Calendar'
import CircularProgress from '../components/CircularProgress'
import { format, parseISO, isSameMonth, endOfMonth, endOfYear, eachMonthOfInterval, addMonths, startOfYear, getDaysInMonth, eachDayOfInterval } from 'date-fns'
import { findOverlappingReservations, isOccupyingStatus, occupiesDate } from '../lib/reservationOverlap'
import { guestLimit } from '../lib/pricing'
import { logActivity, warnIfActivityFailed } from '../lib/activityLog'

interface Stats {
  monthlyRevenue: number
  monthlyExpenses: number
  monthlyProfit: number
  monthlyBookingCount: number
  occupiedNightsCount: number
  occupancyRate: number
  overallRevenue: number
  overallExpenses: number
  overallProfit: number
  reservations: any[]
}

type FinanceScope = 'current' | 'combined'

interface MoneyTotals {
  revenue: number
  expenses: number
  profit: number
}

interface VillaMoneyRow extends MoneyTotals {
  id: string
  name: string
}

function sumMoney(reservations: any[], expenses: any[], monthStart: Date | null): MoneyTotals {
  const revenueRows = reservations.filter(reservation => {
    if (!['confirmed', 'reserved'].includes(reservation.status)) return false
    if (!monthStart) return true
    if (!reservation.check_in) return false
    return isSameMonth(parseISO(reservation.check_in), monthStart)
  })
  const expenseRows = expenses.filter(expense => {
    if (!monthStart) return true
    if (!expense.date) return false
    return isSameMonth(parseISO(expense.date), monthStart)
  })
  const revenue = revenueRows.reduce((sum, item) => sum + (Number(item.total_price) || 0), 0)
  const expenseTotal = expenseRows.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)
  return {
    revenue,
    expenses: expenseTotal,
    profit: revenue - expenseTotal,
  }
}

function peso(amount: number) {
  return `₱${amount.toFixed(2)}`
}

function MoneyBreakdown({ rows }: { rows: VillaMoneyRow[] }) {
  const combined = rows.reduce(
    (totals, row) => ({
      revenue: totals.revenue + row.revenue,
      expenses: totals.expenses + row.expenses,
      profit: totals.profit + row.profit,
    }),
    { revenue: 0, expenses: 0, profit: 0 }
  )

  return (
    <div className="card">
      <div className="table-container">
        <table>
          <thead>
            <tr>
              <th>Villa</th>
              <th>Revenue</th>
              <th>Expenses</th>
              <th>Net Profit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.id}>
                <td>{row.name}</td>
                <td>{peso(row.revenue)}</td>
                <td>{peso(row.expenses)}</td>
                <td style={{ color: row.profit >= 0 ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}>
                  {peso(row.profit)}
                </td>
              </tr>
            ))}
            <tr>
              <td style={{ fontWeight: 700 }}>Combined</td>
              <td style={{ fontWeight: 700 }}>{peso(combined.revenue)}</td>
              <td style={{ fontWeight: 700 }}>{peso(combined.expenses)}</td>
              <td style={{ fontWeight: 700, color: combined.profit >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                {peso(combined.profit)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}

export default function Dashboard() {
  const { user } = useAuth()
  const { currentProperty, properties } = useProperty()
  const [stats, setStats] = useState<Stats>({ 
    monthlyRevenue: 0, monthlyExpenses: 0, monthlyProfit: 0, monthlyBookingCount: 0, occupiedNightsCount: 0, occupancyRate: 0,
    overallRevenue: 0, overallExpenses: 0, overallProfit: 0,
    reservations: [] 
  })
  const [loading, setLoading] = useState(true)
  const [selectedMonth, setSelectedMonth] = useState(format(new Date(), 'yyyy-MM'))
  const currentYear = format(new Date(), 'yyyy')
  const [rangeFrom, setRangeFrom] = useState(`${currentYear}-01`)
  const [rangeTo, setRangeTo] = useState(`${currentYear}-12`)
  const [allReservations, setAllReservations] = useState<any[]>([])
  const [allExpenses, setAllExpenses] = useState<any[]>([])
  const [financeReservations, setFinanceReservations] = useState<any[]>([])
  const [financeExpenses, setFinanceExpenses] = useState<any[]>([])
  const [financeScope, setFinanceScope] = useState<FinanceScope>('current')

  useEffect(() => {
    if (user && currentProperty) {
      fetchData()
    }
  }, [user, currentProperty, properties])

  useEffect(() => {
    calculateStats()
  }, [selectedMonth, allReservations, allExpenses, financeReservations, financeExpenses, financeScope])

  const fetchData = async () => {
    if (!currentProperty) return
    const propertyIds = (properties.length > 0 ? properties : [currentProperty]).map(property => property.id)
    try {
      setLoading(true)
      
      const { data: reservations, error: resError } = await supabase
        .from('reservations')
        .select('*')
        .in('property_id', propertyIds)
      
      if (resError) throw resError

      const { data: expenses, error: expError } = await supabase
        .from('expenses')
        .select('*')
        .in('property_id', propertyIds)

      if (expError) throw expError

      const reservationRows = reservations || []
      const expenseRows = expenses || []
      setFinanceReservations(reservationRows)
      setFinanceExpenses(expenseRows)
      setAllReservations(reservationRows.filter(item => item.property_id === currentProperty.id))
      setAllExpenses(expenseRows.filter(item => item.property_id === currentProperty.id))

    } catch (error) {
      console.error('Error fetching data:', error)
    } finally {
      setLoading(false)
    }
  }

  const calculateStats = () => {
    // Monthly Stats
    const start = parseISO(`${selectedMonth}-01`)
    const end = endOfMonth(start)
    const daysInMonth = getDaysInMonth(start)
    
    let occupiedDaysCount = 0
    const monthDays = eachDayOfInterval({ start, end })

    monthDays.forEach(day => {
      const isOccupied = allReservations.some(r => {
        if (!['confirmed', 'reserved'].includes(r.status)) return false
        if (!r.check_in || !r.check_out) return false
        return occupiesDate(r.check_in, r.check_out, format(day, 'yyyy-MM-dd'))
      })
      if (isOccupied) occupiedDaysCount++
    })

    const occupancyRate = (occupiedDaysCount / daysInMonth) * 100

    const currentMonthReservations = allReservations.filter(r => {
      if (!r.check_in) return false
      return isSameMonth(parseISO(r.check_in), start) && ['confirmed', 'reserved'].includes(r.status)
    })

    const moneyReservations = financeScope === 'combined' ? financeReservations : allReservations
    const moneyExpenses = financeScope === 'combined' ? financeExpenses : allExpenses
    const monthMoney = sumMoney(moneyReservations, moneyExpenses, start)
    const overallMoney = sumMoney(moneyReservations, moneyExpenses, null)

    setStats({
      monthlyRevenue: monthMoney.revenue,
      monthlyExpenses: monthMoney.expenses,
      monthlyProfit: monthMoney.profit,
      monthlyBookingCount: currentMonthReservations.length,
      occupiedNightsCount: occupiedDaysCount,
      occupancyRate,
      overallRevenue: overallMoney.revenue,
      overallExpenses: overallMoney.expenses,
      overallProfit: overallMoney.profit,
      reservations: allReservations
    })
  }

  // Generate months starting from the beginning of the current year (2026)
  const months = eachMonthOfInterval({
    start: startOfYear(new Date()),
    end: addMonths(new Date(), 12)
  })

  const rangeMonths = eachMonthOfInterval({
    start: startOfYear(new Date()),
    end: endOfYear(addMonths(new Date(), 12))
  })

  const activeBookingsInMonth = (monthDate: Date) =>
    allReservations.filter(r => {
      if (!r.check_in) return false
      if (!['confirmed', 'reserved'].includes(r.status)) return false
      return isSameMonth(parseISO(r.check_in), monthDate)
    })

  const occupancyForMonth = (monthDate: Date) => {
    const days = getDaysInMonth(monthDate)
    let occupiedNights = 0
    eachDayOfInterval({ start: monthDate, end: endOfMonth(monthDate) }).forEach(day => {
      const isOccupied = allReservations.some(r => {
        if (!['confirmed', 'reserved'].includes(r.status)) return false
        if (!r.check_in || !r.check_out) return false
        return occupiesDate(r.check_in, r.check_out, format(day, 'yyyy-MM-dd'))
      })
      if (isOccupied) occupiedNights++
    })
    return {
      occupiedNights,
      days,
      occupancyRate: days > 0 ? (occupiedNights / days) * 100 : 0,
    }
  }

  const rangeStart = parseISO(`${rangeFrom}-01`)
  const rangeEnd = parseISO(`${rangeTo}-01`)
  const rangedMonths = eachMonthOfInterval({ start: rangeStart, end: rangeEnd })
  const monthlyBreakdown = rangedMonths.map(monthDate => {
    const bookings = activeBookingsInMonth(monthDate)
    const revenue = bookings.reduce((sum, item) => sum + (Number(item.total_price) || 0), 0)
    const occupancy = occupancyForMonth(monthDate)
    return {
      key: format(monthDate, 'yyyy-MM'),
      label: format(monthDate, 'MMMM yyyy'),
      bookings: bookings.length,
      revenue,
      occupancyRate: occupancy.occupancyRate,
      occupiedNights: occupancy.occupiedNights,
      days: occupancy.days,
    }
  })
  const rangeMonthCount = monthlyBreakdown.length
  const rangeBookingTotal = monthlyBreakdown.reduce((sum, row) => sum + row.bookings, 0)
  const rangeRevenueTotal = monthlyBreakdown.reduce((sum, row) => sum + row.revenue, 0)
  const rangeOccupiedNights = monthlyBreakdown.reduce((sum, row) => sum + row.occupiedNights, 0)
  const rangeDays = monthlyBreakdown.reduce((sum, row) => sum + row.days, 0)
  const averageBookings = rangeMonthCount > 0 ? rangeBookingTotal / rangeMonthCount : 0
  const averageRevenue = rangeMonthCount > 0 ? rangeRevenueTotal / rangeMonthCount : 0
  const averageBookingValue = rangeBookingTotal > 0 ? rangeRevenueTotal / rangeBookingTotal : 0
  const averageOccupancy = rangeDays > 0 ? (rangeOccupiedNights / rangeDays) * 100 : 0

  const otherProperty = (() => {
    if (!currentProperty) return null
    const targetSlug = currentProperty.slug === 'villa-1' ? 'villa-2' : currentProperty.slug === 'villa-2' ? 'villa-1' : null
    if (!targetSlug) return null
    return properties.find(property => property.slug === targetSlug) ?? null
  })()

  const otherVillaLabel = otherProperty
    ? otherProperty.slug === 'villa-1'
      ? 'Solana 1'
      : otherProperty.slug === 'villa-2'
        ? 'Solana 2'
        : otherProperty.name
    : null

  const selectedMonthDate = parseISO(`${selectedMonth}-01`)
  const canCombineFinances = properties.length > 1
  const showingCombined = financeScope === 'combined' && canCombineFinances
  const financeScopeLabel = showingCombined ? 'Both villas' : (currentProperty?.name || 'This villa')
  const villaMoney = (periodStart: Date | null): VillaMoneyRow[] =>
    properties.map(property => ({
      id: property.id,
      name: property.name,
      ...sumMoney(
        financeReservations.filter(item => item.property_id === property.id),
        financeExpenses.filter(item => item.property_id === property.id),
        periodStart,
      ),
    }))

  const moveReservation = async (reservation: {
    id: string
    check_in: string
    check_out: string
    status: string
    pax?: number | null
    guest_name?: string | null
  }) => {
    if (!currentProperty || !otherProperty || !otherVillaLabel) throw new Error('The other villa is not available.')

    const guests = reservation.pax ?? 2
    const limit = guestLimit(otherProperty)
    if (limit != null && guests > limit) {
      throw new Error(`${otherVillaLabel} allows up to ${limit} guests. This booking has ${guests}.`)
    }

    if (isOccupyingStatus(reservation.status)) {
      const { data: existing, error: conflictError } = await supabase
        .from('reservations')
        .select('id, guest_name, check_in, check_out, status')
        .eq('property_id', otherProperty.id)
        .in('status', ['confirmed', 'reserved'])

      if (conflictError) throw conflictError

      const conflicts = findOverlappingReservations(existing || [], reservation.check_in, reservation.check_out)
      if (conflicts.length > 0) {
        const first = conflicts[0]
        const range = `${format(parseISO(first.check_in), 'MMM d, yyyy')} – ${format(parseISO(first.check_out), 'MMM d, yyyy')}`
        const extra = conflicts.length > 1 ? ` and ${conflicts.length - 1} more` : ''
        throw new Error(`${otherVillaLabel} is already booked by ${first.guest_name} (${range}${extra}).`)
      }
    }

    const { data, error } = await supabase
      .from('reservations')
      .update({ property_id: otherProperty.id })
      .eq('id', reservation.id)
      .select('id')

    if (error) throw error
    if (!data?.length) throw new Error('Could not move this booking.')

    const fromLabel = currentProperty.slug === 'villa-1'
      ? 'Solana 1'
      : currentProperty.slug === 'villa-2'
        ? 'Solana 2'
        : currentProperty.name
    const guestName = reservation.guest_name?.trim() || 'a guest'
    const logged = await logActivity({
      propertyId: otherProperty.id,
      action: 'reservation.moved',
      entityType: 'reservation',
      entityId: reservation.id,
      summary: `You moved ${guestName} from ${fromLabel} to ${otherVillaLabel}`,
      changes: [{
        field: 'villa',
        from: fromLabel,
        to: otherVillaLabel,
        from_id: currentProperty.id,
      }],
    })
    warnIfActivityFailed(logged)

    setFinanceReservations(current =>
      current.map(item => item.id === reservation.id ? { ...item, property_id: otherProperty.id } : item)
    )
    setAllReservations(current => current.filter(item => item.id !== reservation.id))
  }

  return (
    <AuthGuard>
      <div>
        <div className="page-header month-selector-header">
            <h1 style={{ marginBottom: 0 }}>Dashboard{currentProperty ? ` — ${currentProperty.name}` : ''}</h1>
            <div className="month-selector" style={{ flexWrap: 'wrap' }}>
                {canCombineFinances && (
                  <>
                    <label htmlFor="finance-scope">Finances</label>
                    <select
                      id="finance-scope"
                      value={financeScope}
                      onChange={(e) => setFinanceScope(e.target.value as FinanceScope)}
                    >
                      <option value="current">{currentProperty?.name || 'This villa'}</option>
                      <option value="combined">Both villas</option>
                    </select>
                  </>
                )}
                <label>Month:</label>
                <select 
                    value={selectedMonth} 
                    onChange={(e) => setSelectedMonth(e.target.value)}
                >
                    {months.map(date => (
                        <option key={format(date, 'yyyy-MM')} value={format(date, 'yyyy-MM')}>
                            {format(date, 'MMMM yyyy')}
                        </option>
                    ))}
                </select>
            </div>
        </div>
        
        <div className="dashboard-header">
          <div>
             <Calendar
               reservations={stats.reservations}
               currentMonth={parseISO(`${selectedMonth}-01`)}
               onMonthChange={(date) => setSelectedMonth(format(date, 'yyyy-MM'))}
               propertySlug={currentProperty?.slug}
               moveTargetLabel={otherVillaLabel}
               onMoveReservation={otherProperty ? moveReservation : undefined}
             />
          </div>
          <div className="card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}>
            <h3 style={{ marginTop: 0 }}>Welcome, {user?.user_metadata?.full_name || user?.email}</h3>
            <p style={{ marginBottom: '1.5rem', color: 'var(--text-muted)' }}>
              You have {stats.monthlyBookingCount} confirmed bookings occupying <strong>{stats.occupiedNightsCount} nights</strong> in {format(parseISO(`${selectedMonth}-01`), 'MMMM yyyy')}.
            </p>
            
            <CircularProgress percentage={stats.occupancyRate} primaryColor="var(--success)" />
            <p style={{ marginTop: '1rem', marginBottom: 0, color: 'var(--text-muted)', fontWeight: 500 }}>
              Occupancy Rate
            </p>
          </div>
        </div>

        {/* Monthly Stats */}
        <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', color: 'var(--text-muted)' }}>
          Monthly Overview ({format(selectedMonthDate, 'MMMM yyyy')}{canCombineFinances ? ` · ${financeScopeLabel}` : ''})
        </h2>
        {showingCombined && (
          <p style={{ marginTop: '-0.5rem', marginBottom: '1rem', color: 'var(--text-muted)' }}>
            Combined totals for {properties.map(property => property.name).join(' and ')}.
          </p>
        )}
        <div className="grid-3" style={{ marginBottom: showingCombined ? '1rem' : '2rem' }}>
          <div className="card">
            <h3>Revenue</h3>
            <div className="stat-value" style={{ color: 'var(--primary)' }}>{peso(stats.monthlyRevenue)}</div>
          </div>
          <div className="card">
            <h3>Expenses</h3>
            <div className="stat-value" style={{ color: 'var(--danger)' }}>{peso(stats.monthlyExpenses)}</div>
          </div>
          <div className="card">
            <h3>Net Profit</h3>
            <div className="stat-value" style={{ color: stats.monthlyProfit >= 0 ? 'var(--success)' : 'var(--danger)' }}>
              {peso(stats.monthlyProfit)}
            </div>
          </div>
        </div>
        {showingCombined && <MoneyBreakdown rows={villaMoney(selectedMonthDate)} />}

        {/* Overall Stats */}
        <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', color: 'var(--text-muted)' }}>
          All Time Overview{canCombineFinances ? ` · ${financeScopeLabel}` : ''}
        </h2>
        <div className="grid-3" style={{ marginBottom: showingCombined ? '1rem' : undefined }}>
          <div className="card">
            <h3>Total Revenue</h3>
            <div className="stat-value" style={{ color: 'var(--primary)' }}>{peso(stats.overallRevenue)}</div>
          </div>
          <div className="card">
            <h3>Total Expenses</h3>
            <div className="stat-value" style={{ color: 'var(--danger)' }}>{peso(stats.overallExpenses)}</div>
          </div>
          <div className="card">
            <h3>Net Profit</h3>
            <div className="stat-value" style={{ color: stats.overallProfit >= 0 ? 'var(--success)' : 'var(--danger)' }}>
              {peso(stats.overallProfit)}
            </div>
          </div>
        </div>
        {showingCombined && <MoneyBreakdown rows={villaMoney(null)} />}

        {/* Average booking over a chosen month range */}
        <div className="page-header" style={{ marginTop: '2rem', flexWrap: 'wrap', gap: '1rem' }}>
          <h2 style={{ fontSize: '1.25rem', marginBottom: 0, color: 'var(--text-muted)' }}>
            Average Booking{canCombineFinances ? ` · ${currentProperty?.name || 'This villa'}` : ''}
          </h2>
          <div className="month-selector" style={{ flexWrap: 'wrap' }}>
            <label htmlFor="range-from">From</label>
            <select
              id="range-from"
              value={rangeFrom}
              onChange={(e) => {
                const next = e.target.value
                setRangeFrom(next)
                if (next > rangeTo) setRangeTo(next)
              }}
            >
              {rangeMonths.map(date => (
                <option key={`from-${format(date, 'yyyy-MM')}`} value={format(date, 'yyyy-MM')}>
                  {format(date, 'MMMM yyyy')}
                </option>
              ))}
            </select>
            <label htmlFor="range-to">To</label>
            <select
              id="range-to"
              value={rangeTo}
              onChange={(e) => {
                const next = e.target.value
                setRangeTo(next)
                if (next < rangeFrom) setRangeFrom(next)
              }}
            >
              {rangeMonths.map(date => (
                <option key={`to-${format(date, 'yyyy-MM')}`} value={format(date, 'yyyy-MM')}>
                  {format(date, 'MMMM yyyy')}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p style={{ marginTop: '-0.5rem', marginBottom: '1rem', color: 'var(--text-muted)' }}>
          Confirmed and reserved bookings by check-in month, {format(rangeStart, 'MMMM yyyy')} to {format(rangeEnd, 'MMMM yyyy')} ({rangeMonthCount} {rangeMonthCount === 1 ? 'month' : 'months'}).
        </p>
        <div className="grid-3" style={{ marginBottom: '1.5rem', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          <div className="card">
            <h3>Average Bookings</h3>
            <div className="stat-value" style={{ color: 'var(--primary)' }}>{averageBookings.toFixed(1)}</div>
            <p style={{ margin: '0.5rem 0 0', color: 'var(--text-muted)' }}>per month</p>
          </div>
          <div className="card">
            <h3>Occupancy</h3>
            <div className="stat-value" style={{ color: 'var(--success)' }}>{averageOccupancy.toFixed(0)}%</div>
            <p style={{ margin: '0.5rem 0 0', color: 'var(--text-muted)' }}>
              {rangeOccupiedNights} of {rangeDays} nights
            </p>
          </div>
          <div className="card">
            <h3>Average Revenue</h3>
            <div className="stat-value" style={{ color: 'var(--primary)' }}>₱{averageRevenue.toFixed(2)}</div>
            <p style={{ margin: '0.5rem 0 0', color: 'var(--text-muted)' }}>per month</p>
          </div>
          <div className="card">
            <h3>Average Booking Value</h3>
            <div className="stat-value" style={{ color: 'var(--success)' }}>₱{averageBookingValue.toFixed(2)}</div>
            <p style={{ margin: '0.5rem 0 0', color: 'var(--text-muted)' }}>
              {rangeBookingTotal} {rangeBookingTotal === 1 ? 'booking' : 'bookings'} in range
            </p>
          </div>
        </div>
        <div className="card">
          <div className="table-container">
            <table>
              <thead>
                <tr>
                  <th>Month</th>
                  <th>Bookings</th>
                  <th>Occupancy</th>
                  <th>Revenue</th>
                </tr>
              </thead>
              <tbody>
                {monthlyBreakdown.map(row => (
                  <tr key={row.key}>
                    <td>{row.label}</td>
                    <td>{row.bookings}</td>
                    <td>{row.occupancyRate.toFixed(0)}%</td>
                    <td>₱{row.revenue.toFixed(2)}</td>
                  </tr>
                ))}
                <tr>
                  <td style={{ fontWeight: 700 }}>Average</td>
                  <td style={{ fontWeight: 700 }}>{averageBookings.toFixed(1)}</td>
                  <td style={{ fontWeight: 700 }}>{averageOccupancy.toFixed(0)}%</td>
                  <td style={{ fontWeight: 700 }}>₱{averageRevenue.toFixed(2)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </AuthGuard>
  )
}
