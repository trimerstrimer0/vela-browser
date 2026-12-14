import React, { useState } from 'react'
import { ArrowDownToLine, FileUp, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import type { BrowserProfile as Source, ImportResult } from '../shared'
import './import.css'

type Failure = { error: string }
const historyWarnings: Record<NonNullable<ImportResult['historyWarning']>, [string, string]> = {
  busy: [
    'Файл истории занят. Закройте исходный браузер и повторите импорт.',
    'The history file is in use. Close the source browser and try again.',
  ],
  denied: [
    'Нет доступа к файлам истории. Проверьте права на чтение папки профиля.',
    'Access to the history files was denied. Check read permissions for the profile folder.',
  ],
  missing: [
    'Файл истории не найден. Обновите список профилей и выберите исходный профиль заново.',
    'The history file is missing. Refresh the list and select the source profile again.',
  ],
  changed: [
    'История изменилась во время копирования. Закройте исходный браузер и повторите импорт.',
    'History changed while it was being copied. Close the source browser and try again.',
  ],
  journal: [
    'Не удалось проверить журнал базы истории. Откройте исходный браузер, закройте его через меню и повторите импорт.',
    'Vela could not verify the history database journal. Open the source browser, quit it from its menu and try again.',
  ],
  format: [
    'Файл истории повреждён или его формат не поддерживается.',
    'The history file is damaged or its format is unsupported.',
  ],
  read: [
    'Не удалось прочитать историю. Проверьте доступность диска и повторите импорт.',
    'Vela could not read the history file. Check that the drive is available and try again.',
  ],
  snapshot: [
    'Не удалось создать или прочитать временную копию истории. Проверьте свободное место и права на запись в папку Vela.',
    'Vela could not create or read a temporary history copy. Check free space and write permissions for the Vela folder.',
  ],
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
  const [message, setMessage] = useState<string | ImportResult>('')
  const source = sources?.find((s) => s.id === selected)
  const pending = busy !== null
  const spinner = <LoaderCircle className="vp-spin" size={15} aria-hidden />
  const number = (value: number) => value.toLocaleString(t('ru-RU', 'en-US'))
  const noNew = t('Новых записей нет. Повторы пропущены.', 'No new entries. Duplicates were skipped.')

  function summary(result: ImportResult) {
    const b = number(result.bookmarks)
    if (result.historyWarning)
      return (
        <div className="vp-copy">
          <strong>{t('История не импортирована', 'History was not imported')}</strong>
          <small>{t(...historyWarnings[result.historyWarning])}</small>
          <small>{t('Добавлено закладок — ' + b + '.', 'Bookmarks added — ' + b + '.')}</small>
        </div>
      )
    if (!result.bookmarks && !result.history) return noNew
    const h = number(result.history)
    return t(
      'Добавлено закладок — ' + b + ', посещений — ' + h + '.',
      'Bookmarks added — ' + b + '. Visits added — ' + h + '.',
    )
  }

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
      const found: Source[] | Failure | undefined = await call('browserProfiles')
      if (!Array.isArray(found)) {
        setSources(null)
        choose()
        setMessage(
          found?.error ||
            t('Не удалось найти профили. Повторите поиск.', 'Could not list profiles. Try again.'),
        )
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
      const result: ImportResult | Failure | undefined = await call('importBrowser', {
        profile: source.id,
        bookmarks: source.bookmarks && types.bookmarks,
        history: source.history && types.history,
      })
      if (result) setMessage('error' in result ? result.error : result)
      else setMessage(t('Не удалось выполнить импорт. Повторите попытку.', 'Import failed. Try again.'))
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
                'Vela читает историю из временной копии и пропускает повторы. Пароли, cookies и открытые вкладки не переносятся.',
                'Vela reads history from a temporary copy and skips duplicates. Passwords, cookies and open tabs are never imported.',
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
            {typeof message === 'string' ? message : summary(message)}
          </div>
        )}
      </div>
    </section>
  )
}
