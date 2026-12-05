/** A file name for something of the keyboard's, from its name, which may hold anything. */
export const fileNameFor = (keyboardName: string, rest: string) => `${keyboardName.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'keyboard'}-${rest}`

/** Saves the blob through the browser's download, as a click on a link would. */
export function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  // The download reads the address after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
