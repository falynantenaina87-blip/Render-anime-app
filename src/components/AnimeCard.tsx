import { useState } from 'react';
import { Film } from 'lucide-react';
import type { AnimeSeries, LanguageMode } from '../types/stream';

interface AnimeCardProps {
  series: AnimeSeries;
  preferredLang: LanguageMode | 'ALL';
  onSelect: (series: AnimeSeries) => void;
  subtitleOverride?: string;
}

export function AnimeCard({
  series,
  preferredLang,
  onSelect,
  subtitleOverride,
}: AnimeCardProps) {
  const [imgError, setImgError] = useState(false);

  const activeLang: LanguageMode =
    preferredLang === 'VF' && series.hasVf
      ? 'VF'
      : preferredLang === 'VOSTFR' && series.hasVostfr
      ? 'VOSTFR'
      : series.defaultLang;

  const epCount =
    activeLang === 'VF' ? series.vfEpisodesCount : series.vostfrEpisodesCount;

  const langText =
    series.hasVf && series.hasVostfr
      ? 'VF / VOSTFR'
      : series.hasVf
      ? 'VF'
      : 'VOSTFR';

  const seasonCount = series.seasonsCount || series.seasons?.length || 1;
  const isUnavailable = series.isAvailable === false;
  const hasImage = Boolean(series.posterUrl) && !imgError;

  return (
    <button
      type="button"
      onClick={() => onSelect(series)}
      aria-label={
        isUnavailable
          ? `Ouvrir ${series.title} (Non disponible dans StreamApp)`
          : `Ouvrir ${series.title} (${seasonCount > 1 ? `${seasonCount} saisons, ` : ''}${langText}, ${epCount} épisodes)`
      }
      className="group flex flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316] rounded-xl"
    >
      <div
        className={`relative aspect-[3/4] w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#131722] transition-transform duration-200 ease-out group-hover:-translate-y-1 group-hover:border-[#F97316]/50 ${
          isUnavailable ? 'opacity-70' : ''
        }`}
      >
        {hasImage ? (
          <img
            src={series.posterUrl}
            alt={`Affiche de ${series.title}`}
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
          />
        ) : (
          <div
            className="flex h-full w-full flex-col justify-between p-5"
            style={{
              background: `linear-gradient(155deg, ${series.accentHue}26 0%, #131722 52%, #0B0D12 100%)`,
            }}
          >
            <div className="flex items-center justify-between text-xs text-[#9CA3AF] tabular-nums">
              <span>{series.year}</span>
              <Film className="h-4 w-4 text-[#9CA3AF]" aria-hidden="true" />
            </div>
            <div>
              {series.originalTitle && (
                <p className="text-xs font-medium text-[#9CA3AF]">
                  {series.originalTitle}
                </p>
              )}
              <p className="mt-1 font-display text-xl font-extrabold leading-tight text-[#F4F5F7]">
                {series.title}
              </p>
              <div
                aria-hidden="true"
                className="mt-3 h-0.5 w-10"
                style={{ backgroundColor: series.accentHue }}
              />
            </div>
            <p className="text-xs text-[#9CA3AF] tabular-nums">
              {series.genres.slice(0, 2).join(' · ')}
            </p>
          </div>
        )}

        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#0B0D12]/80 to-transparent opacity-80"
        />
      </div>

      <div className="mt-2.5 px-0.5">
        <h3 className="truncate font-display text-base font-bold text-[#F4F5F7] group-hover:text-[#FB923C] transition-colors">
          {series.title}
        </h3>
        <p className="mt-0.5 truncate text-xs text-[#9CA3AF] tabular-nums">
          {isUnavailable
            ? `Indisponible · 0 ép. · ${series.rating.toFixed(1)} ★`
            : subtitleOverride ||
              `${seasonCount > 1 ? `${seasonCount} saisons · ` : ''}${langText} · ${epCount} ép. · ${series.rating.toFixed(1)} ★`}
        </p>
      </div>
    </button>
  );
}
