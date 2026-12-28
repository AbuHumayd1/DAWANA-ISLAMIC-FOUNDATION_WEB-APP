const reserved = new Set(['admin', 'administrator', 'staff', 'supervisor', 'superuser', 'root', 'support', 'system', 'dic', 'dif', 'dawana', 'api', 'tutor', 'operations'])

export class CredentialFieldError extends Error {
  constructor(field, message) {
    super(message)
    this.field = field
  }
}

export function normalizeParticipantUsername(value) {
  if (typeof value !== 'string') throw new CredentialFieldError('username', 'Choose a valid username.')
  if (/\p{C}/u.test(value)) throw new CredentialFieldError('username', 'Username cannot contain control or invisible characters.')
  const username = value.trim().toLowerCase().replace(/[‘’]/g, "'")
  if ([...username].length < 1 || [...username].length > 40) throw new CredentialFieldError('username', 'Username must contain 1–40 characters.')
  if (!/^[\p{L}\p{Nd}][\p{L}\p{Nd}\p{M}_. '-]*$/u.test(username) || username.includes('  ')) {
    throw new CredentialFieldError('username', 'Start with a letter or number; use letters, numbers, single spaces, apostrophes, dots, hyphens or underscores.')
  }
  if (reserved.has(username) || username.startsWith('dic_') || /^(admin(?:istrator)?|staff|dawana|operations)[ ._'-]/.test(username)) {
    throw new CredentialFieldError('username', 'This username is reserved for official use.')
  }
  return username
}

export function participantPassword(value) {
  if (typeof value !== 'string' || !value.length || [...value].length > 128) throw new CredentialFieldError('password', 'Enter a nonempty password of at most 128 characters.')
  return value
}

export function registrationFieldErrors(error) {
  if (error?.field) return { [error.field]: error.message }
  const data = error?.body?.portal_account ?? error?.body
  const result = {}
  for (const field of ['username', 'password', 'password_confirmation']) {
    const message = Array.isArray(data?.[field]) ? data[field][0] : data?.[field]
    if (typeof message === 'string') result[field] = message.slice(0, 300)
  }
  return result
}


// Keep field-specific guidance beside Save as well as beneath the input.
// Do not echo submitted account identifiers or secrets in a summary.
const registrationErrorLabels = { username: 'Username', password: 'Password', password_confirmation: 'Confirm password' }

export function registrationCredentialErrorSummary(fields) {
  return Object.entries(registrationErrorLabels).flatMap(([field, label]) =>
    fields?.[field] ? [`${label}: ${fields[field]}`] : [],
  )
}

export function registrationSaveError(error, fallback) {
  if (error?.statusCode === 429) return 'Too many attempts. Wait before trying again or ask a camp official to help. Your registration details are still here.'
  return error?.message || fallback
}
