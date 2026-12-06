import { useEffect, useRef } from 'react'

// Native modal keeps keyboard and assistive-technology focus in the action.
export default function OperationsDialog({ children, label, busy, onDismiss }) {
  const dialog = useRef(null)
  useEffect(() => {
    const current = dialog.current
    const opener = document.activeElement
    current.showModal()
    return () => {
      current.close()
      if (opener?.isConnected) opener.focus()
    }
  }, [])
  return <dialog ref={dialog} className="ops-panel ops-action-dialog" aria-label={label} onCancel={event => {
    event.preventDefault()
    if (!busy) onDismiss()
  }}>{children}</dialog>
}
