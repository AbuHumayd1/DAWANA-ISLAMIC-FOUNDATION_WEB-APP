import './EarnPoints.css'

const frequencyLabels = { daily:'Daily', prayer:'Per prayer', rawatib:'Per Rawatib occurrence',
  target:'Per verified target', session:'Per session', once:'One-time milestone' }

export default function EarnPoints({ catalogue }) {
  if (!catalogue?.ready || !Array.isArray(catalogue.activities) || !catalogue.activities.length) return <section className="earn-points" aria-label="Earn Points"><h2>Earn Points</h2><p role="status">{catalogue?.message || 'Approved earning opportunities are not available yet.'}</p></section>
  const categories = [...new Set(catalogue.activities.map(row => row.category))]
  return <section className="earn-points" aria-labelledby="earn-points-title">
    <div className="cp-card-title"><div><span className="cp-kicker">MAKE YOUR CONTRIBUTION</span><h2 id="earn-points-title">Earn Points</h2></div></div>
    <p>An authorized officer verifies and records awards.</p>
    <p className="earn-points-guidance">Verified registration, check-in and a valid house assignment are required. Each camper may earn each individual award once per day; each house activity has one winning house per day. Viewing an activity does not award points.</p>
    {categories.map(category => <details className="earn-points-category" key={category}>
      <summary>{category}</summary><ul>{catalogue.activities.filter(row => row.category === category).map(row => <li key={row.code}>
        <div><h3>{row.name}</h3><span>{row.kind === 'individual' ? 'Individual achievement · contributes to your house' : 'Collective house contribution'}</span>
          <small>{frequencyLabels[row.frequency] || 'Officer-verified occurrence'}{row.threshold ? ` · ${row.threshold}% participation threshold` : ''}</small>
        </div><strong>{row.points}<small>points</small></strong>
      </li>)}</ul>
    </details>)}
    <p className="earn-points-guidance">Awards and corrections appear in your contribution history.</p>
  </section>
}
