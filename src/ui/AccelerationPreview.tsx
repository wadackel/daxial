import type { AccelerationSettings } from '../subsystems/dax-pointer'
import { curveAt, percentRatio, type SpeedUnit } from './acceleration'

/** The steps the smooth curve is drawn in. */
const SAMPLES = 24

/** The factor over the ball's speed, drawn as the direction preview draws a movement. */
export function AccelerationPreview({ settings, speed }: { settings: AccelerationSettings; speed: SpeedUnit }) {
  const { slowPercent, fastPercent, fastSpeed, curve } = settings
  const [left, right, top, bottom] = [24, 140, 10, 50]
  // The fast speed sits at three quarters of the axis, so the level after it shows.
  const reach = left + ((right - left) * 3) / 4
  const yMax = Math.max(slowPercent, fastPercent, 100) * 1.15
  const y = (percent: number) => bottom - (percent / yMax) * (bottom - top)
  const at = (t: number) => y(slowPercent + (fastPercent - slowPercent) * curveAt(curve, t))
  const rise =
    fastSpeed === 0
      ? `M${left} ${y(fastPercent)}`
      : `M${left} ${y(slowPercent)}` + Array.from({ length: SAMPLES }, (_, step) => `L${left + ((reach - left) * (step + 1)) / SAMPLES} ${at((step + 1) / SAMPLES)}`).join('')
  const factorLabels = slowPercent === fastPercent || fastSpeed === 0 || Math.abs(y(slowPercent) - y(fastPercent)) < 9 ? [fastPercent] : [slowPercent, fastPercent]
  return (
    <div className="preview" aria-hidden="true">
      <span className="preview-box">
        <svg viewBox="0 0 148 72" width="148" height="72">
          <rect x="0.75" y="0.75" width="146.5" height="70.5" rx="6" fill="#f1f2f6" stroke="#c9cdd8" strokeWidth={1.5} />
          <path d={`M${left} ${top - 2}V${bottom}H${right}`} fill="none" stroke="#c9cdd8" strokeWidth={1} />
          <path d={`M${left} ${y(100)}H${right}`} stroke="#c9cdd8" strokeWidth={1} strokeDasharray="2 2" />
          <path d={`${rise}H${right}`} fill="none" stroke="#1b1d27" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
          {factorLabels.map((percent) => (
            <text key={percent} x={left - 3} y={y(percent) + 3} textAnchor="end" className="preview-axis">
              {percentRatio(percent)}
            </text>
          ))}
          {fastSpeed > 0 && (
            <text x={reach} y={bottom + 10} textAnchor="middle" className="preview-axis">
              {speed.shown(fastSpeed)}
            </text>
          )}
          <text x={right} y={bottom + 19} textAnchor="end" className="preview-axis">
            {speed.unit}
          </text>
        </svg>
        Acceleration
      </span>
    </div>
  )
}
