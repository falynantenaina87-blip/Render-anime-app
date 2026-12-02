import { Download, Play, Trash2 } from 'lucide-react';
import type { DownloadedEpisode } from '../types/stream';

interface DownloadsViewProps {
  downloads: DownloadedEpisode[];
  onReplayDownload: (item: DownloadedEpisode) => void;
  onRemoveDownload: (key: string) => void;
}

export function DownloadsView({
  downloads,
  onReplayDownload,
  onRemoveDownload,
}: DownloadsViewProps) {
  return (
    <div className="space-y-8">
      <section aria-label="Épisodes téléchargés">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-4">
          <div>
            <h2 className="font-display text-2xl font-extrabold text-[#F4F5F7]">
              Téléchargements MP4
            </h2>
            <p className="mt-1 text-sm text-[#9CA3AF]">
              Retrouvez les épisodes téléchargés via votre navigateur et relancez la lecture en ligne à tout moment.
            </p>
          </div>
          <p className="text-sm font-semibold text-[#D1D5DB] tabular-nums">
            {downloads.length} {downloads.length > 1 ? 'épisodes' : 'épisode'}
          </p>
        </div>

        {downloads.length === 0 ? (
          <div className="mt-6 rounded-2xl border border-white/[0.08] bg-[#131722] p-8 text-center">
            <Download className="mx-auto h-7 w-7 text-[#9CA3AF]" aria-hidden="true" />
            <p className="mt-3 font-display text-base font-bold text-[#F4F5F7]">
              Aucun épisode téléchargé pour le moment
            </p>
            <p className="mt-1 text-sm text-[#9CA3AF]">
              Ouvrez une série dans Découvrir ou Catalogue puis cliquez sur Télécharger ou sélectionnez plusieurs épisodes.
            </p>
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-white/[0.08] rounded-2xl border border-white/[0.08] bg-[#131722] px-5">
            {downloads.map((item) => (
              <li
                key={item.key}
                className="flex flex-col gap-4 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="font-display text-base font-bold text-[#F4F5F7] tabular-nums">
                    {item.animeTitle} · Épisode {String(item.episodeNumber).padStart(2, '0')}
                  </p>
                  <p className="mt-0.5 text-xs text-[#9CA3AF] tabular-nums">
                    {item.lang} · MP4 {item.quality} · Enregistré le {item.downloadedAt}
                  </p>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onReplayDownload(item)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-bold text-[#0B0D12] hover:bg-[#FB923C] whitespace-nowrap"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    <span>Regarder</span>
                  </button>

                  <a
                    href={item.downloadUrl}
                    download
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#191F2E] px-3.5 py-2 text-xs font-semibold text-[#F4F5F7] hover:border-[#F97316] whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Retélécharger</span>
                  </a>

                  <button
                    type="button"
                    onClick={() => onRemoveDownload(item.key)}
                    aria-label={`Supprimer ${item.animeTitle} épisode ${item.episodeNumber}`}
                    className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 bg-[#191F2E] text-[#9CA3AF] hover:border-[#EF4444]/60 hover:text-[#FCA5A5]"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
