// Host registration sends the exact memorised ajzā’ to the existing server
// action. These helpers only manage the draft selection and visible search.
export function findEligibleCampers(campers, registeredIds, query) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return campers.filter(camper => {
    if (registeredIds.has(camper.id)) return false
    const identity = [camper.name, camper.participant_number].filter(Boolean).join(' ').toLocaleLowerCase()
    return words.every(word => identity.includes(word))
  }).sort((a,b) => a.name.localeCompare(b.name))
}

export function toggleMemorisedJuz(parts, part, count) {
  if (parts.includes(part)) return parts.filter(value => value !== part)
  if (count === 1) return [part]
  return parts.length < count ? [...parts, part] : parts
}

export function validMemorisedSelection(parts, count) {
  return [1,2,3].includes(count) && parts.length === count &&
    new Set(parts).size === count &&
    parts.every(part => Number.isInteger(part) && part >= 1 && part <= 30)
}
