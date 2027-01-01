import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PortalAccountSettings } from '../src/components/dic/PortalAccountAccess.jsx'
import { participantRequest } from '../src/services/participantApi.js'
import '../src/pages/ParticipantPortal.css'
import '../src/components/dic/PremiumCamperPortal.css'
import '../src/components/dic/CamperWorld.css'

const capabilities = { accounts: { enabled: true } }
function Fixture() {
  const [busy, setBusy] = useState(false)
  return <div className="cp-route"><main className="cp-experience" data-theme={new URLSearchParams(location.search).get('theme') || 'light'}>
    <div className="cp-main cp-security-settings">
      <PortalAccountSettings capabilities={capabilities} busy={busy} onVerify={() => { throw Error('Unexpected OTP recovery') }}
        run={async action => { setBusy(true); try { await action(participantRequest) } finally { setBusy(false) } }} />
    </div>
  </main></div>
}
createRoot(document.getElementById('root')).render(<Fixture />)
