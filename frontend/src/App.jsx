import { useEffect, useMemo, useState } from 'react';

const CART_STORAGE_KEY = 'solstice-roasters-cart-v1';

const ROASTS = [
  { id: 'yirgacheffe', name: 'Ethiopia Yirgacheffe', origin: 'Gedeb, Ethiopia', roast: 'Light', process: 'Washed', notes: 'Bergamot, white peach, jasmine', altitude: '2,050m', priceUsd: 21.0, ratio: 16, tempC: 94 },
  { id: 'huila', name: 'Colombia Huila Pink Bourbon', origin: 'San Agustin, Colombia', roast: 'Light', process: 'Honey', notes: 'Blood orange, caramel, hibiscus', altitude: '1,850m', priceUsd: 23.5, ratio: 15.5, tempC: 93 },
  { id: 'antigua', name: 'Guatemala Antigua Reserve', origin: 'Sacatepequez, Guatemala', roast: 'Medium', process: 'Washed', notes: 'Milk chocolate, toasted almond, cherry', altitude: '1,620m', priceUsd: 18.5, ratio: 15, tempC: 92 },
  { id: 'sumatra', name: 'Sumatra Aceh Gayo', origin: 'Takengon, Indonesia', roast: 'Dark', process: 'Wet-Hulled', notes: 'Cedar, dark cocoa, dried fig', altitude: '1,500m', priceUsd: 17.5, ratio: 14.5, tempC: 90 },
  { id: 'tarrazu', name: 'Costa Rica Tarrazu', origin: 'San Marcos, Costa Rica', roast: 'Medium', process: 'Black Honey', notes: 'Brown sugar, red apple, hazelnut', altitude: '1,700m', priceUsd: 20.0, ratio: 15.5, tempC: 92 },
  { id: 'sidamo-decaf', name: 'Sugarcane Decaf Espresso', origin: 'Cauca, Colombia', roast: 'Medium', process: 'EA Decaf', notes: 'Toffee, baked pear, cocoa nib', altitude: '1,750m', priceUsd: 19.0, ratio: 15, tempC: 91 }
];

const BREW_METHODS = [
  { id: 'v60', name: 'Hario V60', defaultRatio: 16, grind: 'Medium-Fine', bloomFactor: 2.5, targetTime: '2:45 – 3:15' },
  { id: 'chemex', name: 'Chemex', defaultRatio: 15.5, grind: 'Medium-Coarse', bloomFactor: 2.5, targetTime: '3:45 – 4:15' },
  { id: 'french-press', name: 'French Press', defaultRatio: 14.5, grind: 'Coarse', bloomFactor: 2.0, targetTime: '4:00 immersion' },
  { id: 'aeropress', name: 'AeroPress', defaultRatio: 13.5, grind: 'Fine-Medium', bloomFactor: 2.0, targetTime: '1:50 press' }
];

const ROAST_FILTERS = ['All', 'Light', 'Medium', 'Dark'];

export default function App() {
  const [roastFilter, setRoastFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [methodId, setMethodId] = useState('v60');
  const [coffeeGrams, setCoffeeGrams] = useState(18);
  const [selectedRoastId, setSelectedRoastId] = useState(ROASTS[0].id);
  const [cart, setCart] = useState(() => {
    try {
      const saved = localStorage.getItem(CART_STORAGE_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [runtime, setRuntime] = useState({
    service: 'solstice-frontend',
    env: import.meta.env.VITE_APP_ENV || 'local',
    version: import.meta.env.VITE_APP_VERSION || '1.0.0',
    port: 8080
  });

  useEffect(() => {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
    fetch('/runtime-info.json')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.service) setRuntime(data);
      })
      .catch(() => {
        // Ignore when running under Vite dev server without Nginx
      });
  }, []);

  const visibleRoasts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ROASTS.filter((item) => {
      const okRoast = roastFilter === 'All' || item.roast === roastFilter;
      const okQuery =
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.origin.toLowerCase().includes(q) ||
        item.notes.toLowerCase().includes(q);
      return okRoast && okQuery;
    });
  }, [roastFilter, search]);

  const method = BREW_METHODS.find((m) => m.id === methodId) || BREW_METHODS[0];
  const selectedRoast = ROASTS.find((r) => r.id === selectedRoastId) || ROASTS[0];
  const totalWaterMl = Math.round(coffeeGrams * method.defaultRatio);
  const bloomWaterMl = Math.round(coffeeGrams * method.bloomFactor);
  const cartTotal = cart.reduce((sum, entry) => sum + entry.priceUsd * entry.qty, 0);
  const bagCount = cart.reduce((sum, entry) => sum + entry.qty, 0);

  function addToCart(roast) {
    setCart((prev) => {
      const existing = prev.find((item) => item.id === roast.id);
      if (existing) {
        return prev.map((item) => (item.id === roast.id ? { ...item, qty: item.qty + 1 } : item));
      }
      return [...prev, { id: roast.id, name: roast.name, priceUsd: roast.priceUsd, qty: 1 }];
    });
  }

  function updateQty(id, delta) {
    setCart((prev) =>
      prev
        .map((item) => (item.id === id ? { ...item, qty: item.qty + delta } : item))
        .filter((item) => item.qty > 0)
    );
  }

  function exportRecipe() {
    const payload = {
      roaster: 'Roastwell Coffee',
      roast: selectedRoast.name,
      method: method.name,
      doseGrams: coffeeGrams,
      totalWaterMl,
      bloomWaterMl,
      waterTempC: selectedRoast.tempC,
      grind: method.grind,
      targetTime: method.targetTime,
      exportedAt: new Date().toISOString()
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `solstice-${selectedRoast.id}-${method.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page">
      <header className="topbar">
        <div>
          <h1>Roastwell Coffee</h1>
          <p className="subtitle">Small-batch specialty coffee catalog & brew ratio guide · {runtime.env} v{runtime.version}</p>
        </div>
        <div className="cart-summary">
          Bag: <strong>{bagCount}</strong> ({`$${cartTotal.toFixed(2)}`})
        </div>
      </header>

      <section className="calculator">
        <div className="calc-head">
          <h2>Brew Ratio Calculator</h2>
          <button type="button" className="btn-primary" onClick={exportRecipe}>
            Export Brew Card
          </button>
        </div>
        <div className="calc-grid">
          <label>
            Coffee lot
            <select value={selectedRoastId} onChange={(e) => setSelectedRoastId(e.target.value)}>
              {ROASTS.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>
          <label>
            Brew method
            <select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
              {BREW_METHODS.map((m) => (
                <option key={m.id} value={m.id}>{m.name} (1:{m.defaultRatio})</option>
              ))}
            </select>
          </label>
          <label>
            Coffee dose (g)
            <input
              type="number"
              min="10"
              max="60"
              value={coffeeGrams}
              onChange={(e) => setCoffeeGrams(Math.max(10, Math.min(60, Number(e.target.value) || 18)))}
            />
          </label>
        </div>
        <dl className="metrics">
          <div><dt>Total water</dt><dd>{totalWaterMl} ml</dd></div>
          <div><dt>Bloom pour</dt><dd>{bloomWaterMl} ml (35s)</dd></div>
          <div><dt>Water temp</dt><dd>{selectedRoast.tempC} °C</dd></div>
          <div><dt>Grind size</dt><dd>{method.grind}</dd></div>
          <div><dt>Target time</dt><dd>{method.targetTime}</dd></div>
        </dl>
      </section>

      <section className="controls">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search origin or tasting note..."
          aria-label="Search coffee lots"
        />
        <div className="filters" role="tablist" aria-label="Filter by roast level">
          {ROAST_FILTERS.map((level) => (
            <button
              key={level}
              type="button"
              role="tab"
              aria-selected={roastFilter === level}
              className={roastFilter === level ? 'tab active' : 'tab'}
              onClick={() => setRoastFilter(level)}
            >
              {level}
            </button>
          ))}
        </div>
      </section>

      <div className="layout">
        <main className="catalog">
          {visibleRoasts.map((roast) => (
            <article key={roast.id} className="roast-card">
              <div className="roast-meta">{roast.roast} roast · {roast.process} · {roast.altitude}</div>
              <h3>{roast.name}</h3>
              <p className="origin">{roast.origin}</p>
              <p className="notes">Notes: {roast.notes}</p>
              <div className="roast-foot">
                <strong>${roast.priceUsd.toFixed(2)} / 340g</strong>
                <button type="button" className="btn-secondary" onClick={() => addToCart(roast)}>
                  Add bag
                </button>
              </div>
            </article>
          ))}
        </main>

        <aside className="bag">
          <h2>Subscription Bag</h2>
          {cart.length === 0 ? (
            <p className="muted">Your bag is empty. Add single-origin bags to estimate your order.</p>
          ) : (
            <>
              <ul className="bag-list">
                {cart.map((entry) => (
                  <li key={entry.id}>
                    <div>
                      <div className="bag-name">{entry.name}</div>
                      <div className="muted">${(entry.priceUsd * entry.qty).toFixed(2)}</div>
                    </div>
                    <div className="qty-controls">
                      <button type="button" onClick={() => updateQty(entry.id, -1)} aria-label={`Remove one ${entry.name}`}>-</button>
                      <span>{entry.qty}</span>
                      <button type="button" onClick={() => updateQty(entry.id, 1)} aria-label={`Add one ${entry.name}`}>+</button>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="bag-total">
                <span>Estimated total</span>
                <strong>${cartTotal.toFixed(2)}</strong>
              </div>
              <button type="button" className="btn-secondary full" onClick={() => setCart([])}>
                Clear bag
              </button>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
