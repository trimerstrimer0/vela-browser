import React, { useState } from 'react'
import { ArrowDownToLine, FileUp, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import './import.css'

type Source = {
  id: string
  browser: string
  name: string
  bookmarks: boolean
  history: boolean
}
type Props = {
  t: (ru: string, en: string) => string
  call: (name: string, arg?: any) => Promise<any>
  profile: string
}

export function ImportPanel({ t, call, profile }: Props) {
  const [sources, setSources] = useState<Source[] | null>(null)
  const [selected, setSelected] = useState('')
  const [types, setTypes] = useState({ bookmarks: false, history: false })
  const [busy, setBusy] = useState<'scan' | 'browser' | 'html' | null>(null)
  const [message, setMessage] = useState('')
  const source = sources?.find((s) => s.id === selected)
  const pending = busy !== null
  const spinner = <LoaderCircle className="vp-spin" size={15} aria-hidden />
  const number = (value: number) => value.toLocaleString(t('ru-RU', 'en-US'))
  const noNew = t('Новых записей нет. Повторы пропущены.', 'No new entries. Duplicates were skipped.')

  function choose(s?: Source) {
    setSelected(s?.id ?? '')
    setTypes({ bookmarks: !!s?.bookmarks, history: !!s?.history })
    setMessage('')
  }
  async function scan() {
    if (pending) return
    setBusy('scan')
    setMessage('')
    try {
      const found: Source[] | undefined = await call('browserProfiles')
      if (!Array.isArray(found)) {
        setSources(null)
        choose()
        setMessage(t('Не удалось найти профили. Повторите поиск.', 'Could not list profiles. Try again.'))
        return
      }
      setSources(found)
      choose(found.find((s) => s.id === selected) ?? found[0])
    } finally {
      setBusy(null)
    }
  }
  async function run() {
    if (pending || !source || (!types.bookmarks && !types.history)) return
    setBusy('browser')
    setMessage('')
    try {
      const result: { bookmarks: number; history: number } | undefined = await call('importBrowser', {
        profile: source.id,
        bookmarks: source.bookmarks && types.bookmarks,
        history: source.history && types.history,
      })
      if (!result) return
      const b = number(result.bookmarks)
      const h = number(result.history)
      setMessage(
        result.bookmarks || result.history
          ? t(
              'Добавлено закладок — ' + b + ', посещений — ' + h + '.',
              'Bookmarks added — ' + b + '. Visits added — ' + h + '.',
            )
          : noNew,
      )
    } finally {
      setBusy(null)
    }
  }
  async function html() {
    if (pending) return
    setBusy('html')
    setMessage('')
    try {
      const count: number | undefined = await call('import')
      if (typeof count === 'number') {
        const n = number(count)
        setMessage(count ? t('Добавлено закладок — ' + n + '.', 'Bookmarks added — ' + n + '.') : noNew)
      }
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="vp-group vp-import" aria-busy={pending}>
      <h3>{t('Импорт из другого браузера', 'Import from another browser')}</h3>
      <div className="vp-box">
        <div className="vp-row">
          <div className="vp-copy">
            {t('Профили браузеров на этом компьютере', 'Browser profiles on this computer')}
            <small>
              {t(
                'Google Chrome, Яндекс Браузер, Microsoft Edge и Brave.',
                'Google Chrome, Yandex Browser, Microsoft Edge and Brave.',
              )}
            </small>
          </div>
          <button type="button" className="vp-btn vp-import-scan" disabled={pending} onClick={scan}>
            {busy === 'scan' ? spinner : sources ? <RefreshCw size={15} /> : <Search size={15} />}
            {busy === 'scan'
              ? t('Поиск…', 'Searching…')
              : sources
                ? t('Обновить список', 'Refresh list')
                : t('Найти профили', 'Find profiles')}
          </button>
        </div>
        {sources?.length === 0 && (
          <div className="vp-row" role="status">
            <p>
              {t(
                'В стандартных папках браузеров нет доступных закладок или истории. Можно выбрать файл HTML ниже.',
                'No bookmarks or history found in the standard browser folders. You can choose an HTML file below.',
              )}
            </p>
          </div>
        )}
        {source && (
          <div className="vp-form">
            <label>
              {t('Исходный профиль', 'Source profile')}
              <select
                className="vp-import-source"
                disabled={pending}
                value={selected}
                onChange={(e) => choose(sources?.find((s) => s.id === e.target.value))}
              >
                {sources?.map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.browser === 'Яндекс Браузер' ? t(s.browser, 'Yandex Browser') : s.browser} · {s.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="vp-import-types">
              {(['bookmarks', 'history'] as const).map((kind) => (
                <label key={kind} className="vp-check" aria-disabled={!source[kind]}>
                  <input
                    type="checkbox"
                    name={kind}
                    disabled={pending || !source[kind]}
                    checked={source[kind] && types[kind]}
                    onChange={(e) => {
                      setTypes({ ...types, [kind]: e.target.checked })
                      setMessage('')
                    }}
                  />
                  {kind === 'bookmarks'
                    ? t('Закладки и папки', 'Bookmarks and folders')
                    : t('История посещений', 'Browsing history')}
                  {!source[kind] && t(' (недоступно)', ' (unavailable)')}
                </label>
              ))}
            </div>
            <p>
              {t(
                'Перед импортом закройте исходный браузер. Vela добавит только веб-адреса и пропустит повторы. Пароли, cookies и открытые вкладки останутся в исходном браузере.',
                'Close the source browser before importing. Vela copies web addresses and skips duplicates. Passwords, cookies and open tabs stay in the source browser.',
              )}
            </p>
            <div className="vp-actions">
              <button
                type="button"
                className="vp-primary vp-import-run"
                disabled={pending || (!types.bookmarks && !types.history)}
                onClick={run}
              >
                {busy === 'browser' ? spinner : <ArrowDownToLine size={15} />}
                <span>
                  {busy === 'browser'
                    ? t('Импорт…', 'Importing…')
                    : t('Импортировать в «' + profile + '»', 'Import into “' + profile + '”')}
                </span>
              </button>
            </div>
          </div>
        )}
        <div className="vp-row">
          <div className="vp-copy">
            {t('Закладки из HTML', 'Bookmarks from HTML')}
            <small>
              {t(
                'Экспортируйте закладки в HTML и выберите файл до 32 МБ для профиля «' + profile + '».',
                'Export your bookmarks as HTML and choose a file up to 32 MB for “' + profile + '”.',
              )}
            </small>
          </div>
          <button type="button" className="vp-btn vp-import-html" disabled={pending} onClick={html}>
            {busy === 'html' ? spinner : <FileUp size={15} />}
            {t('Выбрать файл', 'Choose file')}
          </button>
        </div>
        {message && (
          <div role="status" className="vp-row vp-message vp-import-result">
            {message}
          </div>
        )}
      </div>
    </section>
  )
}
