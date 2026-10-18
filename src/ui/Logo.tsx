/**
 * The daxial mark: a lowercase d whose bowl is the trackball. The colors are literals because
 * Tailwind may leave out a theme variable that no class uses.
 */
export function LogoMark({ size }: { size: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width={size} height={size} aria-hidden="true">
      <rect x="30" y="3" width="8" height="42" rx="4" fill="#1b1d27" />
      <circle cx="20" cy="31" r="13" fill="#5b5bd6" />
    </svg>
  )
}
