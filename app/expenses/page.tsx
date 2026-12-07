'use client'
import { useEffect, useState, FormEvent, ChangeEvent } from 'react'
import { supabase } from '../../lib/supabaseClient'
import AuthGuard from '../../components/AuthGuard'
import { useProperty } from '../../components/PropertyProvider'
import { Database } from '../../lib/database.types'
import { addMonths, eachMonthOfInterval, format, isSameMonth, max, min, parseISO, startOfMonth, startOfYear } from 'date-fns'
import { describeEdits, expenseChanges, formatPeso, logActivity, warnIfActivityFailed } from '../../lib/activityLog'

type Expense = Database['public']['Tables']['expenses']['Row']
type NewExpense = Database['public']['Tables']['expenses']['Insert']

function splitAmount(total: number, parts: number): number[] {
  const cents = Math.round(Number(total) * 100)
  const base = Math.floor(cents / parts)
  let remainder = cents - base * parts
  return Array.from({ length: parts }, () => {
    const share = base + (remainder > 0 ? 1 : 0)
    if (remainder > 0) remainder -= 1
    return share / 100
  })
}

function splitPreview(total: number, properties: { name: string }[]): string {
  if (!Number.isFinite(total) || total <= 0 || properties.length < 2) {
    return 'The amount is divided evenly and saved once for each villa.'
  }
  const shares = splitAmount(total, properties.length)
  const parts = properties.map((property, index) => `${formatPeso(shares[index])} on ${property.name}`)
  return `${formatPeso(total)} becomes ${parts.join(' and ')}.`
}

export default function Expenses() {
  const { currentProperty, properties } = useProperty()
  const [expenses, setExpenses] = useState<Expense[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [splitBoth, setSplitBoth] = useState(false)
  const [selectedMonth, setSelectedMonth] = useState(format(new Date(), 'yyyy-MM'))
  const [formData, setFormData] = useState<Omit<NewExpense, 'id' | 'created_at' | 'user_id' | 'property_id'>>({
    description: '',
    amount: 0,
    category: 'other',
    date: new Date().toISOString().split('T')[0]
  })

  useEffect(() => {
    if (currentProperty) {
      fetchExpenses()
    }
  }, [currentProperty])

  const fetchExpenses = async () => {
    if (!currentProperty) return
    try {
      setLoading(true)
      const { data, error } = await supabase
        .from('expenses')
        .select('*')
        .eq('property_id', currentProperty.id)
        .order('date', { ascending: false })
      
      if (error) throw error
      setExpenses(data || [])
    } catch (error) {
      console.error('Error fetching expenses:', error)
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

      const newExpense: NewExpense = {
        ...formData,
        user_id: user.id,
        property_id: currentProperty.id
      }

      const previous = editingId ? expenses.find(item => item.id === editingId) : undefined
      const description = newExpense.description.trim()

      if (editingId) {
        const { error: updateError } = await supabase
          .from('expenses')
          .update(newExpense)
          .eq('id', editingId)
        if (updateError) throw updateError

        const changes = previous ? expenseChanges(previous, {
          description,
          amount: Number(newExpense.amount),
          category: newExpense.category || 'other',
          date: newExpense.date || '',
        }) : []
        if (!previous || changes.length > 0) {
          const logged = await logActivity({
            propertyId: currentProperty.id,
            action: 'expense.updated',
            entityType: 'expense',
            entityId: editingId,
            summary: changes.length
              ? `You changed ${previous?.description || description}: ${describeEdits(changes)}`
              : `You updated ${description}`,
            changes,
          })
          warnIfActivityFailed(logged)
        }
      } else if (splitBoth && properties.length >= 2) {
        const total = Number(newExpense.amount)
        if (!Number.isFinite(total) || total <= 0) {
          throw new Error('Enter an amount greater than 0 to split across both villas')
        }
        const shares = splitAmount(total, properties.length)
        const rows = properties.map((property, index) => ({
          description,
          amount: shares[index],
          category: newExpense.category,
          date: newExpense.date,
          user_id: user.id,
          property_id: property.id,
        }))
        const { data: created, error: insertError } = await supabase
          .from('expenses')
          .insert(rows)
          .select('id, property_id')
        if (insertError) throw insertError
        if (!created || created.length !== properties.length) {
          throw new Error('Could not save the expense on both villas')
        }

        const splitNote = properties.length === 2 ? 'both villas' : `${properties.length} villas`
        let logError: string | undefined
        for (const row of created) {
          const share = shares[properties.findIndex(property => property.id === row.property_id)]
          const logged = await logActivity({
            propertyId: row.property_id,
            action: 'expense.created',
            entityType: 'expense',
            entityId: row.id,
            summary: `You added ${description}, ${formatPeso(share)} (split from ${formatPeso(total)} across ${splitNote})`,
          })
          if (!logged.ok && !logError) logError = logged.error
        }
        if (logError) warnIfActivityFailed({ ok: false, error: logError })
      } else {
        const { data: created, error: insertError } = await supabase
          .from('expenses')
          .insert([newExpense])
          .select('id')
          .single()
        if (insertError) throw insertError

        const logged = await logActivity({
          propertyId: currentProperty.id,
          action: 'expense.created',
          entityType: 'expense',
          entityId: created.id,
          summary: `You added ${description}, ${formatPeso(Number(newExpense.amount))}`,
        })
        warnIfActivityFailed(logged)
      }
      
      setShowForm(false)
      setEditingId(null)
      setSplitBoth(false)
      setFormData({ description: '', amount: 0, category: 'other', date: new Date().toISOString().split('T')[0] })
      fetchExpenses()
    } catch (error: any) {
      alert('Error saving expense: ' + error.message)
    }
  }

  const handleEdit = (expense: Expense) => {
    setSplitBoth(false)
    setEditingId(expense.id)
    setFormData({
      description: expense.description,
      amount: expense.amount,
      category: expense.category,
      date: expense.date
    })
    setShowForm(true)
  }

  const handleDelete = async (id: string) => {
    if (!window.confirm('Delete this expense?')) return
    const existing = expenses.find(item => item.id === id)
    try {
      const { error } = await supabase.from('expenses').delete().eq('id', id)
      if (error) throw error
      if (currentProperty && existing) {
        const logged = await logActivity({
          propertyId: currentProperty.id,
          action: 'expense.deleted',
          entityType: 'expense',
          entityId: id,
          summary: `You deleted ${existing.description}, ${formatPeso(Number(existing.amount))}`,
        })
        warnIfActivityFailed(logged)
      }
      fetchExpenses()
    } catch (error: any) {
      alert('Error: ' + error.message)
    }
  }

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const value = e.target.name === 'amount' ? Number(e.target.value) : e.target.value
    setFormData({ ...formData, [e.target.name]: value })
  }

  const expenseMonthDates = expenses
    .filter(item => item.date)
    .map(item => startOfMonth(parseISO(item.date)))
  const monthOptions = eachMonthOfInterval({
    start: min([startOfYear(new Date()), ...expenseMonthDates]),
    end: max([addMonths(new Date(), 12), ...expenseMonthDates]),
  })
  const selectedMonthDate = parseISO(`${selectedMonth}-01`)
  const monthlyExpenses = expenses.filter(item => item.date && isSameMonth(parseISO(item.date), selectedMonthDate))
  const sumAmounts = (rows: Expense[]) => rows.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)
  const monthlyTotal = sumAmounts(monthlyExpenses)
  const overallTotal = sumAmounts(expenses)

  const renderExpenseTable = (rows: Expense[], emptyLabel: string) => (
    <div className="card table-container">
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Description</th>
            <th>Category</th>
            <th>Amount</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={5} style={{ textAlign: 'center' }}>{emptyLabel}</td></tr>
          ) : rows.map(item => (
            <tr key={item.id}>
              <td>{item.date}</td>
              <td>{item.description}</td>
              <td style={{ textTransform: 'capitalize' }}>{item.category}</td>
              <td style={{ fontWeight: '500', color: 'var(--danger)' }}>-₱{item.amount}</td>
              <td>
                <button className="btn-primary" style={{ marginRight: '0.5rem', padding: '0.25rem 0.5rem', fontSize: '0.875rem' }} onClick={() => handleEdit(item)}>Edit</button>
                <button className="btn-danger" style={{ padding: '0.25rem 0.5rem', fontSize: '0.875rem' }} onClick={() => handleDelete(item.id)}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <AuthGuard>
      <div>
        <div className="page-header month-selector-header">
          <h1 style={{ marginBottom: 0 }}>Expenses{currentProperty ? ` — ${currentProperty.name}` : ''}</h1>
          <div className="month-selector" style={{ flexWrap: 'wrap' }}>
            <label htmlFor="expense-month">Month:</label>
            <select
              id="expense-month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
            >
              {monthOptions.map(date => (
                <option key={format(date, 'yyyy-MM')} value={format(date, 'yyyy-MM')}>
                  {format(date, 'MMMM yyyy')}
                </option>
              ))}
            </select>
            <button className="btn-primary" onClick={() => {
              setShowForm(!showForm)
              if (showForm) {
                setEditingId(null)
                setSplitBoth(false)
                setFormData({ description: '', amount: 0, category: 'other', date: new Date().toISOString().split('T')[0] })
              }
            }}>
              {showForm ? 'Cancel' : '+ Record Expense'}
            </button>
          </div>
        </div>

        {showForm && (
          <div className="card">
            <h3>{editingId ? 'Edit Expense' : 'Record Expense'}</h3>
            <form onSubmit={handleCreate}>
              <div className="grid-3">
                <input name="description" placeholder="Description" value={formData.description} onChange={handleChange} className="input-field" required />
                <input name="amount" type="number" placeholder="Amount" value={formData.amount || ''} onChange={handleChange} className="input-field" required />
                <select name="category" value={formData.category} onChange={handleChange} className="input-field">
                  <option value="maintenance">Maintenance</option>
                  <option value="supplies">Supplies</option>
                  <option value="utilities">Utilities</option>
                  <option value="other">Other</option>
                </select>
                <input name="date" type="date" value={formData.date || ''} onChange={handleChange} className="input-field" required />
              </div>
              {!editingId && properties.length >= 2 && (
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', margin: '0.25rem 0 0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={splitBoth}
                    onChange={(e) => setSplitBoth(e.target.checked)}
                    style={{ marginTop: '0.2rem' }}
                  />
                  <span>
                    Split across both villas
                    <span className="field-hint" style={{ display: 'block' }}>
                      {splitBoth
                        ? splitPreview(Number(formData.amount), properties)
                        : 'Turn this on to divide the amount evenly and save it once for each villa.'}
                    </span>
                  </span>
                </label>
              )}
              <button type="submit" className="btn-primary" style={{ marginTop: '1rem' }}>
                {editingId ? 'Update Expense' : splitBoth ? 'Save on both villas' : 'Save Expense'}
              </button>
            </form>
          </div>
        )}

        {loading ? <p>Loading...</p> : (
          <>
            <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem', color: 'var(--text-muted)' }}>
              {format(selectedMonthDate, 'MMMM yyyy')}
            </h2>
            <div className="card" style={{ marginBottom: '1.5rem' }}>
              <h3>Expenses this month</h3>
              <div className="stat-value" style={{ color: 'var(--danger)' }}>-₱{monthlyTotal.toFixed(2)}</div>
              <p style={{ margin: '0.5rem 0 0', color: 'var(--text-muted)' }}>
                {monthlyExpenses.length} {monthlyExpenses.length === 1 ? 'expense' : 'expenses'}
              </p>
            </div>
            {renderExpenseTable(monthlyExpenses, `No expenses in ${format(selectedMonthDate, 'MMMM yyyy')}.`)}

            <h2 style={{ fontSize: '1.25rem', margin: '0.5rem 0 1rem', color: 'var(--text-muted)' }}>All Expenses</h2>
            <div className="card" style={{ marginBottom: '1.5rem' }}>
              <h3>Total expenses</h3>
              <div className="stat-value" style={{ color: 'var(--danger)' }}>-₱{overallTotal.toFixed(2)}</div>
              <p style={{ margin: '0.5rem 0 0', color: 'var(--text-muted)' }}>
                {expenses.length} {expenses.length === 1 ? 'expense' : 'expenses'}
              </p>
            </div>
            {renderExpenseTable(expenses, 'No expenses found.')}
          </>
        )}
      </div>
    </AuthGuard>
  )
}
