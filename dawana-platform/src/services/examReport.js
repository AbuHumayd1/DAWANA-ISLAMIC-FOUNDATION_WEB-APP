export function downloadExamReport({ pdf }, exam, entry) {
  const bytes = Uint8Array.from(atob(pdf), c => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const link = document.createElement('a')
  link.href = url
  link.download = ['Dawana', 'exam', exam, entry].filter(Boolean).join('-') + '.pdf'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
