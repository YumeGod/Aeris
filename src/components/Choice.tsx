import type { CSSProperties, ReactNode } from 'react'

export function Choice<T extends string>({
  label,
  choices,
  value,
  onSelect,
  navigation,
  disabled,
}: {
  label: string
  choices: [T, string, ReactNode?][]
  value: T
  onSelect: (value: T) => void
  navigation?: boolean
  disabled?: boolean
}) {
  return (
    <div className={navigation ? 'pref-sections' : 'pref-line'}>
      {!navigation && <span>{label}</span>}
      <div
        className="pref-choices"
        role="radiogroup"
        aria-label={label}
        style={
          {
            '--pref-count': choices.length,
            '--pref-index': choices.findIndex(([key]) => key === value),
          } as CSSProperties
        }
      >
        <i className="pref-selection" aria-hidden />
        {choices.map(([key, name, glyph]) => (
          <label key={key}>
            <input
              type="radio"
              name={label}
              value={key}
              checked={value === key}
              disabled={disabled}
              onChange={() => onSelect(key)}
            />
            <span>
              {glyph}
              {name}
            </span>
          </label>
        ))}
      </div>
    </div>
  )
}
