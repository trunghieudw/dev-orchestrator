import { useEffect, useState } from 'react'
import { ArrowRight, RotateCcw, Sparkles } from 'lucide-react'

type Props = {
  hasConfigured: boolean
  onStartConnect: () => void
  onEnterApp?: () => void
}

type SparkleSpec = {
  id: number
  tx: string
  ty: string
  rot: string
  size: number
  blue: boolean
  delay: string
}

const SPARKLES: SparkleSpec[] = [
  { id: 1, tx: '-76px', ty: '-54px', rot: '-40deg', size: 12, blue: true, delay: '0.54s' },
  { id: 2, tx: '72px', ty: '-58px', rot: '45deg', size: 10, blue: false, delay: '0.56s' },
  { id: 3, tx: '-96px', ty: '8px', rot: '-25deg', size: 8, blue: false, delay: '0.57s' },
  { id: 4, tx: '92px', ty: '12px', rot: '30deg', size: 13, blue: true, delay: '0.55s' },
  { id: 5, tx: '-58px', ty: '54px', rot: '-55deg', size: 9, blue: true, delay: '0.58s' },
  { id: 6, tx: '58px', ty: '52px', rot: '50deg', size: 7, blue: false, delay: '0.59s' },
  { id: 7, tx: '-16px', ty: '-82px', rot: '18deg', size: 9, blue: false, delay: '0.55s' },
  { id: 8, tx: '24px', ty: '68px', rot: '-22deg', size: 11, blue: true, delay: '0.57s' },
  { id: 9, tx: '-42px', ty: '-28px', rot: '60deg', size: 6, blue: true, delay: '0.60s' },
  { id: 10, tx: '40px', ty: '-24px', rot: '-65deg', size: 6, blue: false, delay: '0.61s' },
]

const HEADLINE_PHRASES = ['Chào mừng', 'đến với', 'Dev Orchestrator.']
const FEATURE_CHIPS = ['Task Pack & Git', 'Daily Logwork 9h', 'Dev Notes', 'Sprint Insights']

export function MagicWandIntro({ hasConfigured, onStartConnect, onEnterApp }: Props) {
  const [playKey, setPlayKey] = useState(0)
  const [skipped, setSkipped] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false,
  )
  const [settled, setSettled] = useState(() => skipped)
  const [logoFallback, setLogoFallback] = useState(false)

  useEffect(() => {
    if (skipped) {
      setSettled(true)
      return
    }
    setSettled(false)
    const id = window.setTimeout(() => setSettled(true), 2150)
    return () => window.clearTimeout(id)
  }, [playKey, skipped])

  function replay() {
    setSkipped(false)
    setSettled(false)
    setPlayKey((current) => current + 1)
  }

  return (
    <div
      key={playKey}
      data-skipped={skipped ? 'true' : 'false'}
      className="magic-intro-root scroll-stable relative flex h-full w-full flex-col items-center overflow-y-auto overflow-x-hidden bg-white px-6 py-10 text-[#111111]"
    >
      <div className="magic-dot-grid pointer-events-none fixed inset-0" aria-hidden="true" />
      <div
        className="magic-ambient-glow pointer-events-none fixed left-1/2 top-[42%] h-[440px] w-[440px] rounded-full"
        aria-hidden="true"
      />

      {settled ? (
        <div className="fixed right-6 top-6 z-20 flex items-center gap-2">
          <button type="button" onClick={replay} className="btn btn-soft">
            <Sparkles size={14} strokeWidth={1.5} className="text-[#1D8BF1]" />
            <RotateCcw size={14} strokeWidth={1.5} />
            <span>Phát lại hiệu ứng</span>
          </button>
        </div>
      ) : null}

      <div className="relative z-10 my-auto flex w-full max-w-[680px] flex-col items-center text-center">
        <div className="pointer-events-none relative mb-2 h-24 w-48" aria-hidden="true">
          <span className="magic-ripple-inner absolute left-1/2 top-[62%] h-36 w-36 rounded-full border border-[#1D8BF1]/45" />
          <span className="magic-ripple-outer absolute left-1/2 top-[62%] h-52 w-52 rounded-full border border-[#1D8BF1]/30" />

          {SPARKLES.map((item) => (
            <svg
              key={item.id}
              width={item.size}
              height={item.size}
              viewBox="0 0 24 24"
              fill={item.blue ? '#1D8BF1' : '#18181B'}
              style={
                {
                  '--tx': item.tx,
                  '--ty': item.ty,
                  '--rot': item.rot,
                  '--spark-delay': item.delay,
                } as React.CSSProperties
              }
              className="magic-sparkle-item absolute left-1/2 top-[62%]"
            >
              <path d="M12 1.5L14.5 9.5L22.5 12L14.5 14.5L12 22.5L9.5 14.5L1.5 12L9.5 9.5Z" />
            </svg>
          ))}

          <div className="magic-wand-arm absolute left-1/2 top-[16%] -ml-9 h-[96px] w-[96px]">
            <svg viewBox="0 0 120 120" width="96" height="96" fill="none">
              <defs>
                <filter id="wand-star-glow" x="-40%" y="-40%" width="180%" height="180%">
                  <feDropShadow dx="0" dy="0" stdDeviation="2.5" floodColor="#1D8BF1" floodOpacity="0.4" />
                </filter>
              </defs>
              <path d="M88 94L40 46" stroke="#18181B" strokeWidth="1.75" strokeLinecap="round" />
              <path d="M51 57L46 52" stroke="#1D8BF1" strokeWidth="2.2" strokeLinecap="round" />
              <path
                d="M32 24L35.4 33.6L45 37L35.4 40.4L32 50L28.6 40.4L19 37L28.6 33.6Z"
                fill="#1D8BF1"
                stroke="#1D8BF1"
                strokeWidth="1.2"
                strokeLinejoin="round"
                filter="url(#wand-star-glow)"
              />
            </svg>
          </div>
        </div>

        <div className="magic-logo-reveal relative overflow-hidden rounded-2xl px-4 py-1.5">
          {!logoFallback ? (
            <img
              src="/brand/logo-full-dark.svg"
              alt="Dev Orchestrator"
              onError={() => setLogoFallback(true)}
              className="h-11 w-auto select-none"
            />
          ) : (
            <span className="inline-flex items-center gap-2.5 text-[20px] font-semibold tracking-tight text-[#111111]">
              <img src="/brand/logo-icon-dark.svg" alt="" className="h-8 w-8" />
              <span>Dev Orchestrator</span>
            </span>
          )}
          <span className="magic-shimmer-beam pointer-events-none absolute inset-y-0 left-0 w-16" aria-hidden="true" />
        </div>

        <h1 className="mt-5 text-[30px] font-medium leading-[1.15] tracking-[-0.03em] text-[#111111] sm:text-[36px]">
          {HEADLINE_PHRASES.map((phrase, index) => (
            <span
              key={phrase}
              className="magic-word-rise mr-2 last:mr-0"
              style={{ '--word-delay': `${1.02 + index * 0.06}s` } as React.CSSProperties}
            >
              {phrase}
            </span>
          ))}
        </h1>

        <p className="magic-subtitle-reveal mt-3.5 max-w-[460px] text-[14px] leading-6 text-[#71717A]">
          Không gian làm việc local-first cho developer — gom trọn Task Pack, Git, Daily Logwork 9h và Dev Notes vào một nơi duy nhất.
        </p>

        <div className="magic-chips-reveal mt-5 flex flex-wrap items-center justify-center gap-2">
          {FEATURE_CHIPS.map((chip) => (
            <span
              key={chip}
              className="inline-flex items-center rounded-full border border-[#EBEBEB] bg-[#F5F5F5] px-3 py-1 text-[12px] font-medium text-[#3F3F46]"
            >
              {chip}
            </span>
          ))}
        </div>

        <div className="magic-cta-reveal mt-7 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={onStartConnect}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#18181B] px-6 text-[14px] font-medium text-white transition-colors hover:bg-[#27272A]"
          >
            <span>Bắt đầu thiết lập kết nối</span>
            <ArrowRight size={16} strokeWidth={1.5} />
          </button>
          {hasConfigured && onEnterApp ? (
            <button type="button" onClick={onEnterApp} className="btn h-10 px-5 text-[13.5px]">
              Vào thẳng Workspace
            </button>
          ) : null}
        </div>
      </div>

      <footer className="magic-footer-reveal relative z-10 mt-12 flex flex-wrap items-center justify-center gap-3 text-[12px] text-[#9CA3AF]">
        <span>Crafted by Lê Trung Hiếu · Local-First · Dữ liệu &amp; PAT chỉ lưu trên máy của bạn</span>
        {!settled ? (
          <button
            type="button"
            onClick={() => setSkipped(true)}
            className="text-[12px] font-medium text-[#52525B] underline-offset-4 hover:text-[#111111] hover:underline"
          >
            Bỏ qua hiệu ứng
          </button>
        ) : null}
      </footer>
    </div>
  )
}
