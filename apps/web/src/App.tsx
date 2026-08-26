const navItems = [
  "Command Center",
  "Compliance",
  "Conversion",
  "Advised",
  "Pipeline",
  "SLM Performance",
  "Reports",
  "Settings",
];

export function App() {
  return (
    <main className="shell" aria-labelledby="page-title">
      <header className="masthead">
        <div className="masthead__meta">
          <span className="brand-mark">Aster Hospitals</span>
          <span>Command Center foundation</span>
        </div>
        <div className="masthead__title">
          <div>
            <p className="eyebrow">Daily Operations Briefing</p>
            <h1 id="page-title">Aster Hospitals Command Center</h1>
          </div>
          <div className="scope-card" role="status">
            <span>Authorized scope denied</span>
            <strong>No role scope loaded</strong>
          </div>
        </div>
        <nav className="top-nav" aria-label="Primary">
          {navItems.map((item) => (
            <button type="button" key={item} className="top-nav__item">
              {item}
            </button>
          ))}
        </nav>
      </header>

      <section className="notice" aria-labelledby="freshness-title">
        <div>
          <p className="eyebrow">Data Quality</p>
          <h2 id="freshness-title">Freshness unavailable</h2>
          <p>
            No live patient data loaded. Metrics remain unavailable until
            governed contracts, authorization scope, freshness, and source
            reconciliation are connected.
          </p>
        </div>
        <span className="status-pill">Patient data absent</span>
      </section>
    </main>
  );
}
