import { t as tr, language } from '../../locales/i18n.ts'
import { CalendarClock, ChevronDown, Clock3, CalendarDays } from 'lucide-react'
import { useState, useEffect } from 'react'
import { Choice } from '../../components/Choice'
import { localInput, parseTime, scheduleTime, showTime, validTime } from './planner'
import { useDisclosure } from '../../motion/transitions'

export function TimePicker({ initial, onChange }: { initial?: number; onChange: (at?: number) => void }) {
  const [preset, setPreset] = useState<'hour' | 'morning' | 'custom'>(initial ? 'custom' : 'morning')
  const [input, setInput] = useState(() => localInput(initial ?? scheduleTime('morning')))
  const [date, time] = input.split('T')
  const at = parseTime(input)
  const zone =
    at &&
    new Intl.DateTimeFormat(language(), { timeZoneName: 'short' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value
  const custom = preset === 'custom'
  const ref = useDisclosure(custom)
  function update(value: string) {
    setInput(value)
    onChange(parseTime(value))
  }
  return (
    <div className="plan-time">
      <Choice
        navigation
        label={tr("选择时间")}
        value={preset}
        choices={[
          ['hour', tr("一小时后")],
          ['morning', tr("明早九点")],
          ['custom', tr("自选时间")],
        ]}
        onSelect={(key) => {
          setPreset(key)
          if (key !== 'custom') update(localInput(scheduleTime(key)))
        }}
      />
      <div className="pref-advanced" data-shown={custom} ref={ref} inert={!custom}>
        <div className="pref-advanced-inner">
          <div className="plan-fields">
            <label className="credential">
              <CalendarDays />
              <input
                aria-label={tr("日期")}
                type="date"
                value={date}
                min={localInput(Date.now()).slice(0, 10)}
                max={localInput(Date.now() + 366 * 86400000).slice(0, 10)}
                onChange={(e) => update(e.target.value + 'T' + time)}
              />
            </label>
            <label className="credential">
              <Clock3 />
              <input
                aria-label={tr("时间")}
                type="time"
                value={time}
                onChange={(e) => update(date + 'T' + e.target.value)}
              />
            </label>
          </div>
        </div>
      </div>
      <div className="plan-hint" aria-live="polite" data-error={!validTime(at)}>
        {at && validTime(at) ? showTime(at) + " " + tr("· 本地时间") + " " + (zone || '') : tr("请选择未来 366 天内的有效时间")}
      </div>
    </div>
  )
}

// Only this label updates every second, keeping the glass scene and list stable.
export function UndoLabel({ until }: { until: number }) {
  const seconds = () => Math.max(0, Math.ceil((until - Date.now()) / 1000))
  const [left, setLeft] = useState(seconds)
  useEffect(() => {
    const timer = window.setInterval(() => setLeft(seconds()), 250)
    return () => clearInterval(timer)
  }, [until])
  return (
    <span className="plan-countdown" aria-live="off">
      {left > 0 ? left + " " + tr("秒后发送") : tr("正在提交")}
    </span>
  )
}

export type Timing = { at?: number }
export function DeliveryTime({
  value,
  onChange,
  delay,
  hostedPassword,
}: {
  value?: Timing
  onChange: (value?: Timing) => void
  delay?: number
  hostedPassword: boolean
}) {
  const expand = useDisclosure(!!value)
  const [chosen, choose] = useState<Timing>(() => ({ at: scheduleTime('morning') }))
  function pick(at?: number) {
    choose({ at })
    onChange({ at })
  }
  return (
    <div className="plan-send">
      <button
        type="button"
        className="pref-expand"
        aria-expanded={!!value}
        onClick={() => onChange(value ? undefined : chosen)}
      >
        <span>
          <CalendarClock size={17} />
          {tr("定时发送")}
        </span>
        <ChevronDown size={16} />
      </button>
      <div ref={expand} className="pref-advanced" inert={!value}>
        <div className="pref-advanced-inner">
          <TimePicker onChange={pick} />
        </div>
      </div>
      {!value && !!delay && <div className="plan-hint">{tr("确认后有")} {delay} {tr("秒可撤销发送")}</div>}
      {hostedPassword && (!!value || !!delay) && (
        <div className="plan-hint">{tr("为在离线时投递，服务器将为此任务临时加密保管邮箱密码。")}</div>
      )}
    </div>
  )
}
