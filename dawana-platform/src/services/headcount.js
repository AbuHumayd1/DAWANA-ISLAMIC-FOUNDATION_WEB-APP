const fold = value => String(value || '').normalize('NFKC').toLocaleLowerCase('en')

export function searchCampers(rows = [], query = '') {
  const words = fold(query).split(/\s+/).filter(Boolean)
  return rows.filter(row => {
    const text = fold([row.name, row.participant_number, row.academic_class, row.house].join(' '))
    return words.every(word => text.includes(word))
  })
}
