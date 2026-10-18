import { Cable, Check, CircleDot, CircleQuestionMark, Combine, Keyboard, Layers, List, ListVideo, type LucideIcon, Play, Search, Spline, Undo2, Unplug, Usb } from 'lucide-react'

/**
 * The app's icons, each with the app's size and stroke. They are decorative: an icon carries no text,
 * so a control is named by its own text or `aria-label`, and tests that compare `textContent` see no change.
 */
export interface IconProps {
  size?: number
  className?: string
}

function Glyph({ icon: Icon, size = 16, className }: IconProps & { icon: LucideIcon }) {
  return <Icon size={size} strokeWidth={1.75} aria-hidden="true" focusable="false" className={className} />
}

export const KeymapIcon = (props: IconProps) => <Glyph icon={Keyboard} {...props} />
export const TrackballIcon = (props: IconProps) => <Glyph icon={CircleDot} {...props} />
export const GestureIcon = (props: IconProps) => <Glyph icon={Spline} {...props} />
export const ComboIcon = (props: IconProps) => <Glyph icon={Combine} {...props} />
export const MacroIcon = (props: IconProps) => <Glyph icon={ListVideo} {...props} />
export const StepsIcon = (props: IconProps) => <Glyph icon={List} {...props} />
export const SearchIcon = (props: IconProps) => <Glyph icon={Search} {...props} />
export const HelpIcon = (props: IconProps) => <Glyph icon={CircleQuestionMark} {...props} />
export const CheckIcon = (props: IconProps) => <Glyph icon={Check} {...props} />
export const UndoIcon = (props: IconProps) => <Glyph icon={Undo2} {...props} />
export const UnplugIcon = (props: IconProps) => <Glyph icon={Unplug} {...props} />
export const LayersIcon = (props: IconProps) => <Glyph icon={Layers} {...props} />
export const UsbIcon = (props: IconProps) => <Glyph icon={Usb} {...props} />
export const PlayIcon = (props: IconProps) => <Glyph icon={Play} {...props} />
export const CableIcon = (props: IconProps) => <Glyph icon={Cable} {...props} />

/** A knob seen from the side with a turning arrow under it. Lucide has none, and a dial with a hand reads as a clock. */
export function EncoderIcon({ size = 16, className }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d="M7 6.5a5 2 0 1 0 10 0a5 2 0 1 0-10 0 M7 6.5v6a5 2 0 0 0 10 0v-6 M3 15.5a9 3.5 0 0 0 18 0 M17.8 20.3l3.2-1.4-1.6-3" />
    </svg>
  )
}
