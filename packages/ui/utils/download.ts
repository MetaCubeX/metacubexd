/**
 * Trigger a client-side file download from an in-memory text or Blob payload
 * and release the temporary object URL immediately afterwards.
 */
export function downloadBlob(
  content: BlobPart,
  filename: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}
