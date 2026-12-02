import { useState } from 'react';
import { AlertTriangle, ArrowRight, Info, Megaphone, X } from 'lucide-react';
import type { SiteAnnouncement } from '../types/stream';

interface AnnouncementBannerProps {
  announcements: SiteAnnouncement[];
  onOpenAnime?: (animeId: string) => void;
}

export function AnnouncementBanner({
  announcements,
  onOpenAnime,
}: AnnouncementBannerProps) {
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);

  const visible = announcements.filter(
    (item) => item.active && !dismissedIds.includes(item.id)
  );

  if (visible.length === 0) return null;

  const current = visible[0];
  const toneClasses =
    current.variant === 'warning'
      ? 'border-amber-500/30 bg-amber-500/[0.08] text-[#FDE68A]'
      : current.variant === 'info'
      ? 'border-sky-400/30 bg-sky-500/[0.08] text-[#BAE6FD]'
      : 'border-[#F97316]/35 bg-[#F97316]/[0.09] text-[#FDBA74]';

  const Icon =
    current.variant === 'warning'
      ? AlertTriangle
      : current.variant === 'info'
      ? Info
      : Megaphone;

  return (
    <div
      role="region"
      aria-label="Annonce officielle"
      className="mx-auto max-w-[1280px] px-4 pt-4 sm:px-6"
    >
      <div
        className={`flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${toneClasses}`}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words font-medium leading-relaxed text-[#F4F5F7]">
            {current.message}
          </p>
          {visible.length > 1 && (
            <span className="mt-0.5 shrink-0 text-[11px] font-semibold text-[#9CA3AF] tabular-nums">
              1/{visible.length}
            </span>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 shrink-0 sm:pt-0.5">
          {current.animeId && onOpenAnime && (
            <button
              type="button"
              onClick={() => onOpenAnime(current.animeId!)}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#F97316] px-3 py-1 text-xs font-bold text-[#0B0D12] transition-colors hover:bg-[#FB923C] whitespace-nowrap"
            >
              <span>{current.animeTitle ? `Voir ${current.animeTitle}` : 'Voir l’animé'}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setDismissedIds((prev) => [...prev, current.id])}
            aria-label="Masquer cette annonce"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#9CA3AF] transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
