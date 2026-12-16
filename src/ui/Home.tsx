import { useState, useEffect } from 'react'
import { ArrowRight, ChevronDown, Plus, SlidersHorizontal, EyeOff, History, TrendingUp } from 'lucide-react'
import { engines, type Bookmark, type State } from '../shared'
import { useSuggestions } from './Suggestions'
import { Settings } from 'lucide-react'
import SiteIcon from './SiteIcon'
export type Translate = (ru: string, en: string) => string
export const call = window.vela.request
const yandexHome = 'https://ya.ru/'
const yandexRoot = /^https?:\/\/(?:www\.)?(?:ya|yandex)\.ru\/?(?:[?#].*)?$/i

export function Home({
  state,
  t,
  go,
  edit,
  navigate,
  submitSearch,
}: {
  state: State
  t: Translate
  go: (s: string) => void
  edit: (b?: Bookmark, where?: string) => void
  navigate: (v: string) => void
  submitSearch: (v: string, newTab?: boolean) => void
}) {
  const { settings: p, library: l } = state
  const suggest = useSuggestions(state, t, submitSearch)
  const [date, set] = useState(() => new Date())
  useEffect(() => {
    if (!p.showClock && !p.showDate) return
    const tick = setTimeout(() => set(new Date()), 60015 - (Date.now() % 60000))
    return () => clearTimeout(tick)
  }, [date, p.showClock, p.showDate])
  const label = date.toLocaleDateString(p.language === 'en' ? 'en-US' : 'ru-RU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })
  const favorites = l.bookmarks.filter((b) => b.favorite)
  const showYandex = !state.privateMode && p.showYandex && !favorites.some((b) => yandexRoot.test(b.url))
  function favoriteTile(bookmark?: Bookmark) {
    const url = bookmark?.url ?? yandexHome
    const title = bookmark?.title ?? t('Яндекс', 'Yandex')
    const hint = bookmark ? '' : t(' · Правая кнопка мыши — скрыть', ' · Right-click to hide')
    return (
      <button
        className={bookmark ? 'quick-tile' : 'quick-tile yandex'}
        key={bookmark?.id ?? 'yandex'}
        title={title + ' · ' + url + hint}
        onContextMenu={(e) => {
          e.preventDefault()
          if (bookmark) edit(bookmark)
          else void call('set', { showYandex: false })
        }}
        onClick={() => navigate(url)}
        onAuxClick={(e) => {
          if (e.button === 1) void call('open', url)
        }}
      >
        <span>
          <SiteIcon url={url} size={27} />
        </span>
        <small>{title}</small>
      </button>
    )
  }
  const wall =
    p.wallpaper === 'custom'
      ? state.wallpaper
      : p.wallpaper === 'plain'
        ? ''
        : p.wallpaper === 'dusk'
          ? 'dusk.jpg'
          : 'alpine.jpg'
  return (
    <section
      className={'home-page ' + (wall ? 'photo' : 'solid')}
      style={wall ? { backgroundImage: 'url("' + wall + '")' } : {}}
    >
      <div className="home-scroll">
        <div className="home-center">
          {state.privateMode && (
            <div className="private-hint">
              <EyeOff size={16} />
              {t('Инкогнито · История не сохраняется', 'Private · History is not saved')}
            </div>
          )}
          {(p.showClock || p.showDate) && (
            <div className="timebox">
              {p.showClock && (
                <time>
                  {date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false })}
                </time>
              )}
              {p.showDate && <div>{label[0].toUpperCase() + label.slice(1)}</div>}
            </div>
          )}
          {p.showSearch && (
            <form
              className="start-search"
              onSubmit={(e) => {
                e.preventDefault()
                suggest.dismiss()
                submitSearch(String(new FormData(e.currentTarget).get('q')))
              }}
            >
              <button
                type="button"
                className="engine"
                title={p.engine}
                aria-label={p.engine}
                onClick={() => call('menu', 'engine')}
              >
                <SiteIcon url={engines[p.engine]} size={21} />
                <ChevronDown size={13} />
              </button>
              <input
                name="q"
                {...suggest.inputProps}
                onChange={(e) => suggest.change(e.currentTarget.value)}
                spellCheck={false}
                autoComplete="off"
                aria-label={t('Поиск', 'Search')}
                placeholder={t('Найти в интернете или ввести адрес', 'Search the web or enter an address')}
              />
              {suggest.list}
              <button className="submit" title={t('Перейти', 'Go')}>
                <ArrowRight size={20} />
              </button>
            </form>
          )}
          {p.showFavorites && (
            <div className="favorites">
              {showYandex && favoriteTile()}
              {favorites.map(favoriteTile)}
              <button className="quick-tile add" onClick={() => edit(undefined, 'favorite')}>
                <span>
                  <Plus size={23} />
                </span>
                <small>{t('Добавить', 'Add')}</small>
              </button>
            </div>
          )}
          {((p.showFrequent && !!l.frequent.length) || (p.showClosed && !!l.closed.length)) && (
            <div className="recents">
              {p.showFrequent && !!l.frequent.length && (
                <section>
                  <h3>
                    <TrendingUp />
                    {t('Часто посещаемые', 'Most visited')}
                  </h3>
                  {l.frequent.slice(0, 3).map((b) => (
                    <button key={b.id} title={b.url} onClick={() => navigate(b.url)}>
                      <SiteIcon url={b.url} size={16} />
                      <span>{b.title || b.url}</span>
                    </button>
                  ))}
                </section>
              )}
              {p.showClosed && !!l.closed.length && (
                <section>
                  <h3>
                    <History />
                    {t('Недавно закрытые', 'Recently closed')}
                  </h3>
                  {l.closed.slice(0, 3).map((b) => (
                    <button key={b.id} title={b.url} onClick={() => call('reopen', b.id)}>
                      {b.internal === 'settings' ? (
                        <Settings size={16} />
                      ) : (
                        <SiteIcon url={b.url} size={16} />
                      )}
                      <span>{b.title || b.url}</span>
                    </button>
                  ))}
                </section>
              )}
            </div>
          )}
        </div>
      </div>
      <button className="customize" onClick={() => go('settings/home')}>
        <SlidersHorizontal size={15} />
        {t('Настроить', 'Customize')}
      </button>
    </section>
  )
}
