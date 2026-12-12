export function campVenue(camp) {
  const label = camp?.venue || ''
  const is2026 = String(camp?.camp_start_date || '').startsWith('2026-12-23')
  const knownSchool = /faz(?:il|l)[\s-]*(?:i[\s-]*)?(?:omar|umar)/i.test(label)
  if (is2026 && knownSchool) {
    const address = 'Fazil Omar High School, 24 Arowolo Street, Iwaya, Yaba, Lagos, Nigeria'
    return { label: address, directions: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(address) }
  }
  return { label, directions: camp?.venue_directions_url || '' }
}
