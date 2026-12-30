// Choose the fewest columns that fit all rows at a readable minimum size.
// Very large lobbies rotate through complete rank-ordered pages instead of
// requiring anyone to scroll the projector or hiding lower-ranked players.
export function leaderboardLayout(count, width, height) {
  const maxColumns = Math.max(1, Math.floor((width + 6) / 191))
  const maxRows = Math.max(1, Math.floor((height + 4) / 36))
  const columns = Math.max(1, Math.min(maxColumns, Math.ceil(count / maxRows)))
  const pageSize = Math.max(1, columns * maxRows)
  const pages = Math.max(1, Math.ceil(count / pageSize))
  return { columns, pageSize, pages }
}
