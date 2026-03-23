import { useEffect, useState } from 'react'
import './App.css'

const STORAGE_KEY = 'counter-app:count'
const DEFAULT_COUNT = 0

function readStoredCount() {
  if (typeof window === 'undefined') {
    return DEFAULT_COUNT
  }

  try {
    const storedValue = window.localStorage.getItem(STORAGE_KEY)

    if (storedValue === null) {
      return DEFAULT_COUNT
    }

    if (!/^-?\d+$/.test(storedValue)) {
      return DEFAULT_COUNT
    }

    const parsedValue = Number.parseInt(storedValue, 10)
    return Number.isSafeInteger(parsedValue) ? parsedValue : DEFAULT_COUNT
  } catch {
    return DEFAULT_COUNT
  }
}

function App() {
  const [count, setCount] = useState(readStoredCount)

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(count))
    } catch {
      // Ignore storage write failures so the counter still works in-memory.
    }
  }, [count])

  return (
    <main className="app-shell">
      <section className="counter-card">
        <p className="eyebrow">Persistent Counter</p>
        <h1>{count}</h1>
        <p className="description">
          The counter restores its last value from <code>localStorage</code> and
          safely falls back to zero when stored data is missing or invalid.
        </p>

        <div className="actions" aria-label="Counter controls">
          <button type="button" onClick={() => setCount((value) => value - 1)}>
            Decrease
          </button>
          <button type="button" onClick={() => setCount(DEFAULT_COUNT)}>
            Reset
          </button>
          <button type="button" onClick={() => setCount((value) => value + 1)}>
            Increase
          </button>
        </div>
      </section>
    </main>
  )
}

export default App
