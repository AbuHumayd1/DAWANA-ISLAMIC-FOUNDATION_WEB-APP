import { normalizeParticipantUsername, participantPassword, CredentialFieldError } from './participantCredentials.js'

export function primaryRegistrantPayload(contact) {
  const full_name = String(contact?.fullName || '').trim()
  const email = String(contact?.email || '').trim().toLowerCase()
  const phone = String(contact?.phone || '').trim()
  if (!full_name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter the primary camper or guardian name and a valid booking email before creating the order.')
  return { full_name, email, phone }
}

export function registrationCredentialsPayload(credentials) {
  const existing = credentials?.mode === 'existing'
  const username = existing ? String(credentials.username ?? '').trim().toLowerCase() : normalizeParticipantUsername(credentials?.username)
  if (existing && (!username || username.length > 254 || /\p{Cc}/u.test(username))) {
    throw new CredentialFieldError('username', 'Enter your account username or verified sign-in email.')
  }
  const password = participantPassword(credentials?.password)
  const confirmation = credentials?.password_confirmation || ''
  if (credentials?.mode !== 'existing' && password !== confirmation) throw new CredentialFieldError('password_confirmation', 'Passwords must match.')
  return { username, password, ...(credentials?.mode ? { mode: credentials.mode } : {}),
    ...(credentials?.mode === 'existing' ? {} : { password_confirmation: confirmation }) }
}
