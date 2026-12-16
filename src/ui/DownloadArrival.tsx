import { useEffect, useRef } from 'react'
import { FileDown } from 'lucide-react'
import './downloads.css'

export function DownloadArrival({ reduced }: { reduced: boolean }) {
  const file = useRef<HTMLSpanElement>(null)
  const ring = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (reduced) return
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    let animations: Animation[] = []
    const stop = () => {
      for (const animation of animations) animation.cancel()
      animations = []
    }
    media.addEventListener('change', stop)
    const off = window.vela.listen((key, event) => {
      if (
        key !== 'downloadEvent' ||
        event.phase !== 'started' ||
        media.matches ||
        !file.current ||
        !ring.current ||
        document.hidden
      )
        return
      stop()
      // A compact arc ending on the actual toolbar button, even when the window is resized.
      const frames = Array.from({ length: 25 }, (_, i) => {
        const u = i / 24
        const x = -114 * (1 - u),
          y = 7 * (1 - u) - 25 * 4 * u * (1 - u)
        const scale = 0.8 + 0.28 * Math.sin(Math.PI * u) - 0.45 * u ** 4
        return {
          transform:
            'translate3d(' + x + 'px,' + y + 'px,0) scale(' + scale + ') rotate(' + -14 * (1 - u) + 'deg)',
          opacity: Math.min(1, u * 7, (1 - u) * 6),
        }
      })
      animations = [
        file.current.animate(frames, { duration: 480, easing: 'cubic-bezier(.27,.05,.45,1)' }),
        ring.current.animate(
          [
            { opacity: 0, transform: 'scale(.62)' },
            { opacity: 0.92, offset: 0.26 },
            { opacity: 0, transform: 'scale(1.25)' },
          ],
          { delay: 360, duration: 310, easing: 'ease-out' },
        ),
      ]
    })
    return () => {
      off()
      media.removeEventListener('change', stop)
      stop()
    }
  }, [reduced])
  return (
    <>
      <span className="download-flight" ref={file} aria-hidden>
        <FileDown size={17} />
      </span>
      <span className="download-ring" ref={ring} aria-hidden />
    </>
  )
}
