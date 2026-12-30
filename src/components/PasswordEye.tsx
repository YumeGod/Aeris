import { t as tr } from '../locales/i18n.ts'
import './passwordEye.css'

type Props = {
  visible: boolean
  label: string
  disabled?: boolean
  tip?: boolean
  onToggle: () => void
}

export function PasswordEye({ visible, label, disabled, tip, onToggle }: Props) {
  const action = (visible ? tr("隐藏") : tr("显示")) + label
  return (
    <button type="button" className={tip ? 'ico password-eye' : 'password-eye'}
      aria-label={action} data-tip={tip ? action : undefined} data-visible={visible}
      disabled={disabled} onPointerDown={e => e.preventDefault()} onClick={onToggle}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round"
        strokeLinejoin="round" aria-hidden="true">
        {/* Split at the diagonal so the stroke opens a gap without painting over the glass. */}
        <g>
          <path d="M6.5 6.5Q3.5 8.25 2 12Q5 19 12 19Q15 19 17.5 17.5" />
          <path className="eye-lid" pathLength="100" d="M6.5 6.5Q9 5 12 5Q19 5 22 12Q20.5 15.75 17.5 17.5" />
          <path d="M9.88 9.88a3 3 0 0 0 4.24 4.24" />
          <path className="eye-iris" d="M9.88 9.88a3 3 0 0 1 4.24 4.24" />
        </g>
        <path className="eye-slash" pathLength="100" d="M2 2L22 22" />
      </svg>
    </button>
  )
}
