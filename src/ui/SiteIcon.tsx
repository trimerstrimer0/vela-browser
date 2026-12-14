import {
  siYoutube,
  siGithub,
  siWikipedia,
  siTelegram,
  siReddit,
  siDuckduckgo,
  siBrave,
  siDiscord,
  siTwitch,
  siSpotify,
  siVk,
  siFigma,
  siNotion,
} from 'simple-icons'
import { Globe2 } from 'lucide-react'
const map: Record<string, [typeof siYoutube, string, boolean?]> = {
  'youtube.com': [siYoutube, '#ff1438', true],
  'github.com': [siGithub, 'currentColor'],
  'wikipedia.org': [siWikipedia, 'currentColor'],
  'telegram.org': [siTelegram, '#30a9ec', true],
  'reddit.com': [siReddit, '#ff5317', true],
  'duckduckgo.com': [siDuckduckgo, '#f76942'],
  'brave.com': [siBrave, '#ff6617'],
  'discord.com': [siDiscord, '#687bff'],
  'twitch.tv': [siTwitch, '#ae71ff'],
  'spotify.com': [siSpotify, '#1ed760'],
  'vk.com': [siVk, '#1985ff', true],
  'figma.com': [siFigma, 'currentColor'],
  'notion.so': [siNotion, 'currentColor'],
}
export default function SiteIcon({ url, size = 18 }: { url: string; size?: number }) {
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {}
  if (/(^|[.])google[.](com|ru)$/.test(host))
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path
          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.57c2.09-1.93 3.27-4.77 3.27-8.09Z"
          fill="#4285F4"
        />
        <path
          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.76c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"
          fill="#34A853"
        />
        <path
          d="M5.84 14.11A6.6 6.6 0 0 1 5.49 12c0-.73.13-1.44.35-2.11V7.05H2.18a11.06 11.06 0 0 0 0 9.9Z"
          fill="#FBBC05"
        />
        <path
          d="M12 5.36c1.62 0 3.06.56 4.21 1.64l3.15-3.15A10.55 10.55 0 0 0 12 1a11 11 0 0 0-9.82 6.05l3.66 2.84C6.71 7.29 9.14 5.36 12 5.36Z"
          fill="#EA4335"
        />
      </svg>
    )
  if (/^(?:www\.)?(?:ya|yandex)\.ru$/.test(host))
    return (
      <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden>
        <circle cx="14" cy="14" r="14" fill="#fc3f1d" />
        <path
          fill="white"
          d="M19 5.5h-4.5C10 5.5 7.8 7.8 7.8 11.2c0 2.7 1.3 4.3 3.5 5.7l-3.9 5.6h3.4l4.3-6.6-1.6-1.1c-1.8-1.2-2.7-2.1-2.7-3.8 0-2 1.3-3.1 3.7-3.1H16v14.6h3z"
        />
      </svg>
    )
  if (host === 'www.bing.com') return <b style={{ color: '#3cbdc2', fontSize: size }}>b</b>
  const key = Object.keys(map).find((k) => host === k || host.endsWith('.' + k))
  if (!key) return <Globe2 size={size} strokeWidth={1.65} />
  const [icon, fill, back] = map[key]
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {back && <circle cx="12" cy="12" r={key === 'youtube.com' ? 6 : 10} fill="white" />}
      <path d={icon.path} fill={fill} />
    </svg>
  )
}
