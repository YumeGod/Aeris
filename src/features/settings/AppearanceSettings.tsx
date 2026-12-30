import { useId, type CSSProperties, type RefObject } from 'react'
import { Check, ChevronDown, Image as ImageIcon, Monitor, Moon, RotateCcw, Sun, Trash2 } from 'lucide-react'
import { t as tr } from '../../locales/i18n.ts'
import { Choice } from '../../components/Choice'
import { Icon } from '../../components/Controls'
import { defaultPreferences, type Preferences } from '../../domain/model'

const getGlassSettings = () => [
  ['transparency', tr("玻璃透明度"), 0.2],
  ['blur', tr("模糊程度"), 0.2],
  ['waveStrength', tr("点击水波"), 1],
  ['highlightStrength', tr("动态高光"), 1],
] as const

function Slider({
  label,
  value,
  defaultValue,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  unit = '%',
}: {
  label: string
  value: number
  defaultValue: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  unit?: string
}) {
  const id = useId()
  const progress = (n: number) => ((n - min) / (max - min)) * 100 + '%'
  const current = Math.round(value * 10) / 10
  const isDefault = current === defaultValue
  const spokenUnit = unit === ' px' ? " " + tr("像素") : unit
  return (
    <div className="pref-line">
      <label htmlFor={id}>{label}</label>
      <span className="pref-range">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={current}
          aria-label={label}
          aria-valuetext={current + spokenUnit}
          onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
          style={{
            '--pref-progress': progress(current),
            '--pref-tick': progress(defaultValue),
          } as CSSProperties}
        />
        <button
          type="button"
          className="pref-value"
          aria-label={tr('将{label}恢复为默认值 {value}{unit}', { label, value: defaultValue, unit: spokenUnit })}
          title={tr('默认值 {value}{unit}', { value: defaultValue, unit }) + (isDefault ? '' : tr('，轻点恢复'))}
          aria-disabled={isDefault}
          tabIndex={isDefault ? -1 : 0}
          onClick={() => !isDefault && onChange(defaultValue)}
        >
          <RotateCcw aria-hidden />
          {current}{unit}
        </button>
      </span>
    </div>
  )
}

interface AppearanceProps {
  prefs: Preferences
  night: boolean
  apply: (patch: Partial<Preferences>) => void
  expanded: boolean
  advanced: RefObject<HTMLDivElement | null>
  onToggle: () => void
  wallpaper: {
    input: RefObject<HTMLInputElement | null>
    imageButton: RefObject<HTMLButtonElement | null>
    thumbnail: string
    wallError: string
    chooseImage: (file: File) => Promise<void>
  }
  restored: boolean
  onRestore: () => void
}

export function AppearanceSettings({
  prefs, night, apply, expanded, advanced, onToggle, wallpaper, restored, onRestore,
}: AppearanceProps) {
  const { input, imageButton, thumbnail, wallError, chooseImage } = wallpaper
  const backgrounds: [Preferences['background'], string][] = [
    ['glow', tr("雨霁")],
    ['aurora', tr("水光")],
    ['mist', tr("烟雨")],
    ['dusk', tr("晚汐")],
    ['plain', tr("纯色")],
  ]
  if (prefs.wallpaper) backgrounds.push(['wallpaper', tr("自定")])

  return (
    <>
      <div className="pref-swatches" role="radiogroup" aria-label={tr("背景")}>
        {backgrounds.map(([background, name]) => (
          <label key={background}>
            <input
              type="radio"
              name="background"
              value={background}
              checked={prefs.background === background}
              onChange={() => apply({ background })}
            />
            <span className="pref-swatch" data-background={background} data-night={night}>
              {background === 'wallpaper' && thumbnail && <img src={thumbnail} alt="" />}
            </span>
            <span className="pref-caption">
              {name}
              <Check aria-hidden />
            </span>
          </label>
        ))}
      </div>
      <Choice<Preferences['theme']>
        label={tr('外观主题')}
        value={prefs.theme}
        choices={[
          ['light', tr("浅色"), <Sun />],
          ['dark', tr("深色"), <Moon />],
          ['system', tr("跟随系统"), <Monitor />],
        ]}
        onSelect={(theme) => apply({ theme })}
      />
      <button
        type="button"
        role="switch"
        aria-checked={prefs.rain}
        className="pref-line pref-weather"
        aria-label={tr("微雨")}
        aria-describedby="pref-rain-description"
        onClick={() => apply({ rain: !prefs.rain })}
      >
        <span>
          {tr("微雨")}<small id="pref-rain-description">{tr("读信和写信时自动停雨")}</small>
        </span>
        <span className="pref-toggle" aria-hidden />
      </button>
      <div className="pref-rule" />
      <Slider
        label={tr("正文字号")}
        min={14}
        max={22}
        unit=" px"
        defaultValue={defaultPreferences.fontSize}
        value={prefs.fontSize}
        onChange={(fontSize) => apply({ fontSize })}
      />
      <Choice<Preferences['density']>
        label={tr("列表密度")}
        value={prefs.density}
        choices={[
          ['comfortable', tr("舒适")],
          ['compact', tr("紧凑")],
        ]}
        onSelect={(density) => apply({ density })}
      />
      <div className="pref-rule" />
      <button
        type="button"
        className="pref-expand"
        aria-expanded={expanded}
        aria-controls="pref-advanced"
        onClick={onToggle}
      >
        {tr("高级外观")} <ChevronDown />
      </button>
      <div
        id="pref-advanced"
        className="pref-advanced"
        ref={advanced}
        inert={!expanded}
        onTransitionEnd={(event) => {
          if (
            expanded &&
            event.target === event.currentTarget &&
            event.propertyName === 'grid-template-rows' &&
            !event.currentTarget.contains(document.activeElement) &&
            !event.currentTarget.matches(':active')
          ) {
            event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
          }
        }}
      >
        <div className="pref-advanced-inner">
          <div className="pref-line pref-wallpaper">
            <span>{tr("自定义壁纸")}</span>
            <div className="pref-image-actions">
              <input
                type="file"
                aria-label={tr("选择壁纸")}
                accept="image/*"
                hidden
                ref={input}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  if (file) void chooseImage(file)
                }}
              />
              <button
                type="button"
                ref={imageButton}
                className="pref-image"
                onClick={() => input.current?.click()}
              >
                {thumbnail ? <img src={thumbnail} alt="" /> : <ImageIcon />}
                {prefs.wallpaper ? tr("更换图片") : tr("选择图片")}
              </button>
              {prefs.wallpaper && (
                <Icon
                  icon={Trash2}
                  className="trash-action"
                  label={tr("移除壁纸")}
                  onClick={() => {
                    apply({
                      wallpaper: undefined,
                      background: prefs.background === 'wallpaper' ? defaultPreferences.background : prefs.background,
                    })
                    imageButton.current?.focus()
                  }}
                />
              )}
            </div>
          </div>
          {wallError && (
            <p className="pref-error" role="alert">
              {wallError}
            </p>
          )}
          {getGlassSettings().map(([key, label, step]) => (
            <Slider
              key={key}
              label={label}
              value={prefs[key]}
              step={step}
              defaultValue={defaultPreferences[key]}
              onChange={(value) => apply({ [key]: value })}
            />
          ))}
          <button
            type="button"
            className="pref-default"
            aria-live="polite"
            onClick={onRestore}
          >
            {restored ? (
              <>
                <Check /> {tr("已恢复默认外观")}
              </>
            ) : (
              <>
                <RotateCcw /> {tr("恢复默认外观")}
              </>
            )}
          </button>
        </div>
      </div>
    </>
  )
}
