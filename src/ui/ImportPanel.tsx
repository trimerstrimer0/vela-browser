import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  Bookmark,
  CircleCheck,
  FileUp,
  History,
  LoaderCircle,
  RefreshCw,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import type { BrowserProfile as Source, ImportResult } from '../shared'
import './import.css'

type Failure = { error: string }
type Prepared = Omit<Source, 'id'> & { ticket: string; destination: string }
type Choices = { passwordManager: boolean; cookiePreference: boolean }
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

function browserName(name: string, t: Props['t']) {
  return name === 'Яндекс Браузер' ? t(name, 'Yandex Browser') : name
}

function ImportReview({
  t,
  review,
  cancel,
  confirm,
}: {
  t: Props['t']
  review: Prepared
  cancel: () => void
  confirm: (choices: Choices) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const title = useId()
  const details = useId()
  const [passwordManager, setPasswordManager] = useState(false)
  const [cookiePreference, setCookiePreference] = useState(false)
  const hasPreference = typeof review.blockThirdParty === 'boolean'

  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    cancelButton.current?.focus({ preventScroll: true })
    return () => modal.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      className="vp-import-dialog"
      aria-labelledby={title}
      aria-describedby={details}
      onCancel={(event) => {
        event.preventDefault()
        cancel()
      }}
    >
      <h3 id={title}>{t('Импортировать данные?', 'Import data?')}</h3>
      <div id={details}>
        <dl className="vp-import-profiles">
          <dt>{t('Откуда', 'From')}</dt>
          <dd>
            {browserName(review.browser, t)} · <bdi>{review.name}</bdi>
          </dd>
          <dt>{t('Куда', 'To')}</dt>
          <dd>
            Vela · <bdi>{review.destination}</bdi>
          </dd>
        </dl>
        <ul className="vp-import-categories">
          {review.bookmarks && (
            <li>
              <Bookmark size={15} aria-hidden />
              {t('Закладки и папки', 'Bookmarks and folders')}
            </li>
          )}
          {review.history && (
            <li>
              <History size={15} aria-hidden />
              {t('История посещений', 'Browsing history')}
            </li>
          )}
        </ul>
        <p>{t('Пароли и cookies не копируются.', 'Passwords and cookies are not copied.')}</p>
      </div>
      <div className="vp-import-options">
        <label>
          <input
            type="checkbox"
            name="passwordManager"
            checked={passwordManager}
            onChange={(event) => setPasswordManager(event.target.checked)}
          />
          <span className="vp-copy">
            {t('Пароли · открыть Google Менеджер паролей', 'Passwords · open Google Password Manager')}
            <small>{t('Откроется в браузере по умолчанию.', 'Opens in your default browser.')}</small>
          </span>
        </label>
        <label>
          <input
            type="checkbox"
            name="cookiePreference"
            checked={cookiePreference}
            onChange={(event) => setCookiePreference(event.target.checked)}
          />
          <span className="vp-copy">
            {hasPreference
              ? t('Cookies · перенести настройку', 'Cookies · import preference')
              : t('Cookies · блокировать сторонние', 'Cookies · block third-party cookies')}
            <small>
              {!hasPreference
                ? t(
                    'У исходного профиля нет явной настройки. Применить блокировку в Vela.',
                    'The source profile has no explicit preference. Enable blocking in Vela.',
                  )
                : review.blockThirdParty
                  ? t('Блокировать сторонние cookies в Vela.', 'Block third-party cookies in Vela.')
                  : t('Разрешать сторонние cookies в Vela.', 'Allow third-party cookies in Vela.')}
            </small>
          </span>
        </label>
      </div>
      <div className="vp-actions">
        <button type="button" className="vp-btn vp-import-cancel" ref={cancelButton} onClick={cancel}>
          {t('Отмена', 'Cancel')}
        </button>
        <button
          type="button"
          className="vp-primary vp-import-confirm"
          onClick={() => confirm({ passwordManager, cookiePreference })}
        >
          {t('Импортировать', 'Import')}
        </button>
      </div>
    </dialog>
  )
}

export function ImportPanel({ t, call, profile }: Props) {
  const [sources, setSources] = useState<Source[] | null>(null)
  const [selected, setSelected] = useState('')
  const [types, setTypes] = useState({ bookmarks: false, history: false })
  const [busy, setBusy] = useState<'scan' | 'prepare' | 'browser' | 'html' | null>(null)
  const [message, setMessage] = useState<string | ImportResult | Failure>('')
  const [review, setReview] = useState<Prepared | null>(null)
  const ticket = useRef<string | null>(null)
  const mounted = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const notice = useRef<HTMLDivElement>(null)
  const source = sources?.find((s) => s.id === selected)
  const pending = busy !== null || !!review
  const warning = typeof message !== 'string' && ('error' in message || !!message.historyWarning)
  const NoticeIcon = warning ? TriangleAlert : CircleCheck
  const spinner = <LoaderCircle className="vp-spin" size={15} aria-hidden />
  const number = (value: number) => value.toLocaleString(t('ru-RU', 'en-US'))
  const noNew = t('Новых записей нет. Повторы пропущены.', 'No new entries. Duplicates were skipped.')
  const failed = { error: t('Не удалось выполнить импорт. Повторите попытку.', 'Import failed. Try again.') }
  const scanFailed = t('Не удалось найти профили. Повторите поиск.', 'Could not list profiles. Try again.')

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (ticket.current) void call('cancelImport', { ticket: ticket.current }).catch(() => {})
      ticket.current = null
    }
  }, [call])

  useLayoutEffect(() => {
    if (message) notice.current?.scrollIntoView({ block: 'nearest' })
  }, [message])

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
        setMessage({ error: found?.error || scanFailed })
        return
      }
      setSources(found)
      choose(found.find((s) => s.id === selected) ?? found[0])
    } catch {
      setMessage({ error: scanFailed })
    } finally {
      setBusy(null)
    }
  }
  async function prepare() {
    if (pending || !source || (!types.bookmarks && !types.history)) return
    setBusy('prepare')
    setMessage('')
    try {
      const result: Prepared | Failure | undefined = await call('prepareImport', {
        profile: source.id,
        bookmarks: source.bookmarks && types.bookmarks,
        history: source.history && types.history,
      })
      if (!result || 'error' in result) {
        setMessage(result ?? failed)
      } else if (!mounted.current) {
        await call('cancelImport', { ticket: result.ticket })
      } else {
        ticket.current = result.ticket
        setReview(result)
      }
    } catch {
      setMessage(failed)
    } finally {
      setBusy(null)
    }
  }
  function cancel() {
    const id = ticket.current
    if (!id) return
    ticket.current = null
    setReview(null)
    void call('cancelImport', { ticket: id }).catch(() => {})
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }
  async function confirm(choices: Choices) {
    const id = ticket.current
    if (!id) return
    ticket.current = null
    setReview(null)
    setBusy('browser')
    try {
      const result: ImportResult | Failure | undefined = await call('importBrowser', {
        ticket: id,
        ...choices,
      })
      setMessage(result ?? failed)
    } catch {
      setMessage(failed)
    } finally {
      setBusy(null)
    }
  }
  async function html() {
    if (pending) return
    setBusy('html')
    setMessage('')
    try {
      const count: number | Failure | undefined = await call('import')
      if (typeof count === 'number') {
        const n = number(count)
        setMessage(count ? t('Добавлено закладок — ' + n + '.', 'Bookmarks added — ' + n + '.') : noNew)
      } else if (count) setMessage(count)
    } catch {
      setMessage(failed)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="vp-group vp-import" aria-busy={busy !== null}>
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
                    {browserName(s.browser, t)} · {s.name}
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
                'Vela читает историю из временной копии и пропускает повторы.',
                'Vela reads history from a temporary copy and skips duplicates.',
              )}
            </p>
            <div className="vp-actions">
              <button
                type="button"
                className="vp-primary vp-import-run"
                ref={trigger}
                disabled={pending || (!types.bookmarks && !types.history)}
                onClick={prepare}
              >
                {busy === 'browser' || busy === 'prepare' ? spinner : <ArrowDownToLine size={15} />}
                <span>
                  {busy === 'browser'
                    ? t('Импорт…', 'Importing…')
                    : busy === 'prepare'
                      ? t('Подготовка…', 'Preparing…')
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
          <div ref={notice} className="vp-row vp-import-result" data-warning={warning}>
            <NoticeIcon size={17} aria-hidden />
            <div role="status" aria-atomic="true">
              {typeof message === 'string' ? message : 'error' in message ? message.error : summary(message)}
            </div>
            <button
              type="button"
              aria-label={t('Закрыть уведомление', 'Dismiss notification')}
              onClick={() => setMessage('')}
            >
              <X size={15} aria-hidden />
            </button>
          </div>
        )}
      </div>
      {review && <ImportReview t={t} review={review} cancel={cancel} confirm={confirm} />}
    </section>
  )
}
