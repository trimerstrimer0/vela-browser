import { useEffect, useState } from 'react'
import { CircleCheck, TriangleAlert, X } from 'lucide-react'
import type { Translate } from './Home'

export function DownloadNotice({ t, open }: { t: Translate; open: () => void }) {
  const [message, show] = useState<{ name: string; failed: boolean }>()
  const [hold, pause] = useState(false)
  useEffect(
    () =>
      window.vela.listen((key, event) => {
        if (key !== 'downloadEvent' || !['completed', 'interrupted'].includes(event.phase)) return
        show({ name: event.name, failed: event.phase === 'interrupted' })
      }),
    [],
  )
  useEffect(() => {
    if (!message || hold) return
    const timer = setTimeout(() => show(undefined), 5000)
    return () => clearTimeout(timer)
  }, [message, hold])
  if (!message) return null
  const close = () => {
    pause(false)
    show(undefined)
  }
  return (
    <div
      className="download-notice"
      data-warning={message.failed}
      onMouseEnter={() => pause(true)}
      onMouseLeave={() => pause(false)}
      onFocus={() => pause(true)}
      onBlur={() => pause(false)}
    >
      {message.failed ? <TriangleAlert size={16} aria-hidden /> : <CircleCheck size={16} aria-hidden />}
      <div role="status" aria-atomic="true">
        <strong>
          {message.failed
            ? t('Загрузка прервана', 'Download interrupted')
            : t('Файл скачан', 'Download complete')}
        </strong>
        <bdi title={message.name}>{message.name}</bdi>
      </div>
      <button
        onClick={() => {
          close()
          open()
        }}
      >
        {t('Загрузки', 'Downloads')}
      </button>
      <button className="ib" aria-label={t('Закрыть уведомление', 'Dismiss notification')} onClick={close}>
        <X size={14} />
      </button>
    </div>
  )
}
