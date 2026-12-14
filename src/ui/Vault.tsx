import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ArrowUpRight,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  LockKeyholeOpen,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import SiteIcon from './SiteIcon'
import './vault.css'

type Props = {
  t: (ru: string, en: string) => string
  call: (name: string, arg?: unknown) => Promise<any>
}
type Item = { id: string; site: string; login: string }
type Status = { exists: boolean; legacy?: boolean; items?: Item[] }
export function Accounts({ t, call }: Props) {
  return (
    <section className="vp-group">
      <h3>{t('Вход на сайты', 'Sign in on the web')}</h3>
      <div className="vp-box">
        <div className="vp-row va-accounts">
          {[
            [t('Аккаунт Google', 'Google Account'), 'https://myaccount.google.com/', 'https://google.com/'],
            [t('Яндекс ID', 'Yandex ID'), 'https://id.yandex.ru/', 'https://ya.ru/'],
          ].map(([label, url, icon]) => (
            <button className="vp-btn" key={url} title={url} onClick={() => call('open', url)}>
              <SiteIcon url={icon} size={17} />
              {label}
              <ArrowUpRight size={15} />
            </button>
          ))}
        </div>
        <div className="vp-row">
          <p>
            {t(
              'Сайт откроется в новой вкладке. Пароли и закладки Vela останутся на компьютере.',
              'Opens in a new tab. Vela passwords and bookmarks stay on this computer.',
            )}
          </p>
        </div>
        <div className="vp-row va-fallback">
          <div className="vp-copy">
            {t('Google не разрешает вход?', 'Google blocking sign-in?')}
            <small>
              {t(
                'Можно открыть аккаунт в браузере по умолчанию. Этот вход действует только там.',
                'Open your account in the default browser. You’ll only be signed in there.',
              )}
            </small>
          </div>
          <button className="vp-btn va-external" onClick={() => call('googleExternal')}>
            {t('Открыть вне Vela', 'Open outside Vela')}
            <ArrowUpRight size={14} />
          </button>
        </div>
      </div>
    </section>
  )
}

export function Vault({ t, call, profile }: Props & { profile: string }) {
  const [status, setStatus] = useState<Status>()
  const [editor, setEditor] = useState<Item | 'new'>()
  const [confirm, setConfirm] = useState<string>()
  const [shown, setShown] = useState<{ id: string; password: string }>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [filter, setFilter] = useState('')
  const revision = useRef(0),
    lastActivity = useRef(0)
  const masterForm = useRef<HTMLFormElement>(null)
  const editing = editor === 'new' ? undefined : editor
  const items = status?.items
  const messages: Record<string, string> = {
    length: t(
      'Введите не менее 12 символов без пробелов по краям.',
      'Use at least 12 characters excluding surrounding spaces.',
    ),
    master: t('Мастер-пароль не подходит или файл изменён.', 'Incorrect master password or modified file.'),
    windows: t(
      'Защита Windows недоступна. Хранилище не открыто.',
      'Windows protection is unavailable. The vault is locked.',
    ),
    format: t(
      'Проверьте учётную запись Windows и целостность файла хранилища.',
      'Check your Windows account and vault file integrity.',
    ),
    write: t(
      'Не удалось сохранить. Проверьте доступ к папке профиля и свободное место.',
      'Could not save. Check your profile folder access and free disk space.',
    ),
    changed: t(
      'Хранилище изменилось. Откройте этот раздел заново.',
      'The vault changed. Reopen this section.',
    ),
    locked: t('Откройте хранилище ещё раз в активном окне.', 'Unlock the vault again in the active window.'),
    site: t(
      'Введите домен или HTTPS-адрес без данных для входа.',
      'Enter a domain or HTTPS address without credentials.',
    ),
    duplicate: t(
      'Этот логин уже сохранён для сайта. Измените существующую запись.',
      'This login is already saved. Edit the existing entry.',
    ),
    busy: t('Подождите, пока завершится предыдущее действие.', 'Wait for the previous operation to finish.'),
    invalid: t('Проверьте сайт, логин и пароль.', 'Check the site, username and password.'),
  }
  function reset() {
    setShown(undefined)
    setEditor(undefined)
    setConfirm(undefined)
    setError('')
    setFilter('')
  }
  function locked() {
    ++revision.current
    masterForm.current?.reset()
    setPending(false)
    reset()
    setStatus((s) => s && { exists: s.exists })
  }
  useEffect(() => {
    const epoch = ++revision.current
    const off = window.vela.listen((name) => {
      if (name === 'vaultLocked') locked()
    })
    const blur = () => {
      masterForm.current?.reset()
      setShown(undefined)
    }
    window.addEventListener('blur', blur)
    void call('vault', { op: 'status' }).then((res) => {
      if (epoch !== revision.current) return
      if (res?.error || !res) setError('locked')
      else setStatus(res)
    })
    return () => {
      ++revision.current
      off()
      window.removeEventListener('blur', blur)
      void call('vault', { op: 'lock' })
    }
  }, [])
  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => setShown(undefined), 15000)
    return () => clearTimeout(timer)
  }, [shown])
  function touch() {
    if (!items || Date.now() - lastActivity.current < 3000) return
    lastActivity.current = Date.now()
    void call('vault', { op: 'touch' })
  }
  async function request(op: string, fields: Record<string, unknown> = {}) {
    if (pending && op !== 'lock') return
    const epoch = ++revision.current
    setPending(true)
    setError('')
    setShown(undefined)
    try {
      const result = await call('vault', { op, ...fields })
      if (revision.current !== epoch) return
      if (result?.error || !result) {
        if (result?.error === 'locked') locked()
        setError(result?.error || 'invalid')
      } else if (op === 'reveal') setShown({ id: String(fields.id), password: result.password })
      else {
        reset()
        setStatus(result)
      }
    } catch {
      if (revision.current === epoch) {
        locked()
        setError('locked')
      }
    } finally {
      if (revision.current === epoch) setPending(false)
    }
  }
  function authenticate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (status?.legacy) {
      const master = new FormData(e.currentTarget).get('master')
      e.currentTarget.reset()
      void request('migrate', { master })
    } else void request(status?.exists ? 'unlock' : 'create')
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    void request('save', {
      id: editing?.id,
      site: form.get('site'),
      login: form.get('login'),
      password: form.get('password'),
    })
  }
  const cancel = t('Отмена', 'Cancel')
  const results = items?.filter((i) =>
    (i.site + ' ' + i.login).toLowerCase().includes(filter.trim().toLowerCase()),
  )
  const warning = error && (
    <p role="alert" className="va-error">
      {messages[error] || messages.invalid}
    </p>
  )
  return (
    <>
      <section className="vp-group va-vault" onKeyDown={touch} onPointerDown={touch} aria-busy={pending}>
        <div className="vp-box">
          <div className="vp-row va-head">
            <span className="va-symbol">
              {items ? <LockKeyholeOpen size={20} /> : <LockKeyhole size={20} />}
            </span>
            <div className="vp-copy">
              {t('Хранилище профиля «' + profile + '»', 'Vault for “' + profile + '”')}
              <small>
                {items
                  ? t(
                      'Блокируется при уходе с вкладки, смене окна или через 2 минуты бездействия.',
                      'Locks when leaving this tab, switching windows or after 2 minutes of inactivity.',
                    )
                  : status?.legacy
                    ? t(
                        'Для переноса паролей из прежней версии нужно ваше согласие.',
                        'Moving passwords from the previous version requires your consent.',
                      )
                    : t(
                        'Vela шифрует пароли на этом компьютере с помощью вашей учётной записи Windows.',
                        'Vela encrypts passwords on this computer using your Windows account.',
                      )}
              </small>
            </div>
            {items && (
              <button className="vp-btn va-lock" onClick={() => request('lock')}>
                <LockKeyhole size={14} />
                {t('Заблокировать', 'Lock')}
              </button>
            )}
          </div>
          {!status ? (
            <div className="vp-row">{warning || t('Загрузка…', 'Loading…')}</div>
          ) : !items ? (
            <form ref={masterForm} className="vp-form va-master" onSubmit={authenticate} autoComplete="off">
              {status.legacy && (
                <>
                  <p>
                    {t(
                      'Введите прежний мастер-пароль один раз. После переноса он больше не понадобится. Старые версии Vela не смогут открыть новый файл.',
                      'Enter your previous master password once. You won’t need it again after migration. Older versions of Vela cannot open the new file.',
                    )}
                  </p>
                  <label>
                    {t('Прежний мастер-пароль', 'Previous master password')}
                    <input
                      name="master"
                      required
                      autoComplete="off"
                      maxLength={512}
                      type="password"
                      disabled={pending}
                    />
                  </label>
                </>
              )}
              <p className="va-protection">
                {t(
                  'Без мастер-пароля любой, кто пользуется вашим разблокированным сеансом Windows, сможет открыть хранилище и увидеть пароли.',
                  'Without a master password, anyone using your unlocked Windows session can open the vault and view your passwords.',
                )}
              </p>
              {warning}
              <div className="vp-actions">
                <button type="submit" className="vp-primary va-auth" disabled={pending}>
                  <KeyRound size={15} />
                  {pending
                    ? t('Подождите…', 'Please wait…')
                    : status.legacy
                      ? t('Перенести и открыть', 'Migrate and open')
                      : status.exists
                        ? t('Открыть хранилище', 'Open vault')
                        : t('Создать хранилище', 'Create vault')}
                </button>
                {status.legacy && (
                  <button className="vp-btn" type="button" disabled={pending} onClick={locked}>
                    {cancel}
                  </button>
                )}
              </div>
            </form>
          ) : (
            <>
              {editor ? (
                <form autoComplete="off" className="vp-form va-editor" onSubmit={save}>
                  <div className="va-fields">
                    <label>
                      {t('Сайт', 'Website')}
                      <input
                        name="site"
                        type="text"
                        autoFocus
                        required
                        defaultValue={editing?.site}
                        placeholder="example.com"
                        maxLength={2048}
                      />
                    </label>
                    <label>
                      {t('Логин или почта', 'Username or email')}
                      <input
                        name="login"
                        type="text"
                        required
                        defaultValue={editing?.login}
                        maxLength={512}
                      />
                    </label>
                  </div>
                  <label>
                    {t('Пароль', 'Password')}
                    <input
                      name="password"
                      type="password"
                      required={!editing}
                      maxLength={4096}
                      autoComplete="new-password"
                      placeholder={
                        editing &&
                        t(
                          'Оставьте пустым, чтобы сохранить прежний пароль',
                          'Leave blank to keep the current password',
                        )
                      }
                    />
                  </label>
                  {warning}
                  <div className="vp-actions">
                    <button className="vp-primary va-save" disabled={pending} type="submit">
                      {t('Сохранить', 'Save')}
                    </button>
                    <button type="button" className="vp-btn" disabled={pending} onClick={reset}>
                      {cancel}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="vp-row va-tools">
                    {items.length ? (
                      <input
                        type="search"
                        value={filter}
                        placeholder={t('Поиск по сайту или логину', 'Search sites or logins')}
                        onChange={(e) => {
                          setFilter(e.target.value)
                          setShown(undefined)
                          setConfirm(undefined)
                        }}
                      />
                    ) : (
                      <p>
                        {t(
                          'Добавьте первый логин и пароль вручную.',
                          'Add your first login and password manually.',
                        )}
                      </p>
                    )}
                    <button
                      className="vp-primary va-add"
                      disabled={pending}
                      onClick={() => {
                        reset()
                        setEditor('new')
                      }}
                    >
                      <Plus size={15} />
                      {t('Добавить', 'Add')}
                    </button>
                  </div>
                  {warning && <div className="vp-row">{warning}</div>}
                  {!!items.length && !results?.length && (
                    <div className="vp-row">
                      <p>{t('Совпадений нет', 'No matches')}</p>
                    </div>
                  )}
                  {results?.map((item) => {
                    const visible = shown?.id === item.id
                    const reveal = visible
                      ? t('Скрыть', 'Hide')
                      : t('Показать на 15 секунд', 'Show for 15 seconds')
                    return (
                      <div className="va-entry" key={item.id}>
                        <div className="vp-row">
                          <SiteIcon url={item.site} size={20} />
                          <div className="vp-copy">
                            <button
                              className="va-site"
                              onClick={() => call('open', item.site)}
                              title={item.site}
                            >
                              {new URL(item.site).host}
                              <ArrowUpRight size={13} />
                            </button>
                            <small>{item.login}</small>
                          </div>
                          <div className="vp-actions">
                            {confirm === item.id ? (
                              <>
                                <button
                                  className="vp-btn vp-danger va-confirm"
                                  disabled={pending}
                                  onClick={() => request('remove', { id: item.id })}
                                >
                                  {t('Удалить запись?', 'Delete entry?')}
                                </button>
                                <button className="vp-btn" onClick={reset}>
                                  {cancel}
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  className="vp-btn va-reveal"
                                  aria-label={reveal}
                                  title={reveal}
                                  disabled={pending}
                                  onClick={() =>
                                    visible ? setShown(undefined) : request('reveal', { id: item.id })
                                  }
                                >
                                  {visible ? <EyeOff size={16} /> : <Eye size={16} />}
                                </button>
                                <button
                                  className="vp-btn va-edit"
                                  title={t('Изменить', 'Edit')}
                                  disabled={pending}
                                  onClick={() => {
                                    reset()
                                    setEditor(item)
                                  }}
                                >
                                  <Pencil size={15} />
                                </button>
                                <button
                                  className="vp-btn va-remove"
                                  title={t('Удалить', 'Delete')}
                                  disabled={pending}
                                  onClick={() => {
                                    reset()
                                    setConfirm(item.id)
                                  }}
                                >
                                  <Trash2 size={15} />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        {visible && (
                          <div className="vp-form va-secret">
                            <label>
                              {t(
                                'Скроется через 15 секунд. Нажмите, чтобы выделить пароль.',
                                'Hidden after 15 seconds. Click to select the password.',
                              )}
                              <input
                                readOnly
                                spellCheck={false}
                                value={shown.password}
                                onFocus={(e) => e.target.select()}
                                onClick={(e) => e.currentTarget.select()}
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </>
              )}
            </>
          )}
        </div>
      </section>
      <Accounts t={t} call={call} />
    </>
  )
}
