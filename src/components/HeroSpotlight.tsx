import { useState } from 'react';
import { Download, Info, Play } from 'lucide-react';
import type { AnimeSeries, LanguageMode } from '../types/stream';

interface HeroSpotlightProps {
  series: AnimeSeries;
  preferredLang: LanguageMode;
  onWatch: (series: AnimeSeries, episodeNumber: number, lang: LanguageMode) => void;
  onDownload: (series: AnimeSeries, episodeNumber: number, lang: LanguageMode) => void;
  onOpenDetail: (series: AnimeSeries) => void;
}

export function HeroSpotlight({
  series,
  preferredLang,
  onWatch,
  onDownload,
  onOpenDetail,
}: HeroSpotlightProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const activeLang: LanguageMode =
    preferredLang === 'VF' && series.hasVf
      ? 'VF'
      : preferredLang === 'VOSTFR' && series.hasVostfr
      ? 'VOSTFR'
      : series.defaultLang;

  const episodeCount =
    activeLang === 'VF' ? series.vfEpisodesCount : series.vostfrEpisodesCount;

  const langLabel =
    series.hasVf && series.hasVostfr
      ? 'VF & VOSTFR'
      : series.hasVf
      ? 'VF'
      : 'VOSTFR';

  return (
    <section
      aria-label="Série animée mise en avant"
      className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#131722]"
    >
      <div className="relative min-h-[380px] lg:min-h-[440px]">
        {!imgFailed && series.backdropUrl ? (
          <img
            src={series.backdropUrl}
            alt={`Illustration de ${series.title}`}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 h-full w-full object-cover object-center"
          />
        ) : (
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-br from-[#191F2E] via-[#131722] to-[#0B0D12]"
          />
        )}

        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#0B0D12] via-[#0B0D12]/85 to-[#0B0D12]/30"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#0B0D12] via-transparent to-transparent"
        />

        <div className="relative z-10 flex min-h-[380px] flex-col justify-end p-6 sm:p-8 lg:min-h-[440px] lg:max-w-2xl lg:p-10">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#D1D5DB] tabular-nums">
            <span className="text-[#FB923C]">À l’affiche</span>
            <span aria-hidden="true">·</span>
            <span>{langLabel}</span>
            <span aria-hidden="true">·</span>
            <span>
              {episodeCount} {episodeCount > 1 ? 'épisodes' : 'épisode'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{series.genres.slice(0, 2).join(' / ')}</span>
            <span aria-hidden="true">·</span>
            <span>{series.rating.toFixed(1)} ★</span>
          </div>

          <h1 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-[#F4F5F7] text-balance sm:text-5xl">
            {series.title}
          </h1>

          <p className="mt-3 line-clamp-3 max-w-xl text-sm leading-relaxed text-[#D1D5DB] sm:text-base">
            {series.synopsis}
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            {series.isAvailable === false ? (
              <button
                type="button"
                onClick={() => onOpenDetail(series)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/15 bg-[#191F2E]/90 px-5 py-2.5 text-sm font-semibold text-[#F4F5F7] transition-colors hover:border-[#F97316]/60 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316]"
              >
                <Info className="h-4 w-4" aria-hidden="true" />
                <span>Non disponible sur StreamApp</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onWatch(series, 1, activeLang)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#F97316] px-5 py-2.5 text-sm font-bold text-[#0B0D12] transition-colors hover:bg-[#FB923C] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316]"
                >
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                  <span>Regarder Ép. 1 ({activeLang})</span>
                </button>

                <button
                  type="button"
                  onClick={() => onDownload(series, 1, activeLang)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/15 bg-[#191F2E]/90 px-4 py-2.5 text-sm font-semibold text-[#F4F5F7] transition-colors hover:border-[#F97316]/60 hover:bg-[#191F2E] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316]"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Télécharger MP4</span>
                </button>

                <button
                  type="button"
                  onClick={() => onOpenDetail(series)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium text-[#D1D5DB] transition-colors hover:text-[#F4F5F7] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316]"
                >
                  <Info className="h-4 w-4" aria-hidden="true" />
                  <span>Tous les épisodes</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
