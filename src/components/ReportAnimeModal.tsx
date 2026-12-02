import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Flag, Send, X } from 'lucide-react';
import type { LanguageMode, ReportKind } from '../types/stream';

interface ReportAnimeModalProps {
  initialKind?: ReportKind;
  initialTitle?: string;
  initialAnimeId?: string;
  initialLang?: LanguageMode;
  initialEpisodeNumber?: number;
  onClose: () => void;
  onSubmitted?: (message: string) => void;
}

export function ReportAnimeModal({
  initialKind = 'missing_anime',
  initialTitle = '',
  initialAnimeId,
  initialLang,
  initialEpisodeNumber,
  onClose,
  onSubmitted,
}: ReportAnimeModalProps) {
  const [kind, setKind] = useState<ReportKind>(initialKind);
  const [title, setTitle] = useState(initialTitle);
  const [lang, setLang] = useState<LanguageMode | ''>(initialLang || '');
  const [episodeInput, setEpisodeInput] = useState(
    initialEpisodeNumber ? String(initialEpisodeNumber) : ''
  );
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (cleanTitle.length < 2) {
      setError('Indiquez le titre complet de l’animé.');
      return;
    }

    setSubmitting(true);
    setError(null);

    const parsedEpisode = episodeInput.trim()
      ? Number.parseInt(episodeInput.trim(), 10)
      : undefined;

    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind,
          animeId: initialAnimeId,
          title: cleanTitle,
          lang: lang || undefined,
          episodeNumber:
            parsedEpisode && Number.isFinite(parsedEpisode) && parsedEpisode >= 1
              ? parsedEpisode
              : undefined,
          note: note.trim() || undefined,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        setError(payload.error || 'Impossible d’envoyer le signalement.');
        return;
      }
      setSubmitted(true);
      onSubmitted?.(payload.message || 'Signalement transmis à l’administrateur.');
    } catch {
      setError('Erreur réseau lors de l’envoi du signalement.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-white/[0.12] bg-[#131722]">
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Flag className="h-4 w-4 shrink-0 text-[#FB923C]" aria-hidden="true" />
            <h2
              id="report-modal-title"
              className="truncate font-display text-lg font-bold text-[#F4F5F7]"
            >
              Signaler ou demander un animé
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fenêtre de signalement"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#191F2E] text-[#D1D5DB] hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {submitted ? (
          <div className="space-y-4 p-6 text-center">
            <CheckCircle2 className="mx-auto h-9 w-9 text-[#4ADE80]" aria-hidden="true" />
            <div>
              <h3 className="font-display text-base font-bold text-[#F4F5F7]">
                Demande envoyée
              </h3>
              <p className="mt-1 text-sm text-[#9CA3AF]">
                Votre signalement pour « {title.trim()} » a bien été transmis à l’administrateur.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-[42px] items-center justify-center rounded-lg bg-[#F97316] px-5 py-2 text-sm font-bold text-[#0B0D12] hover:bg-[#FB923C]"
            >
              Fermer
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 p-5">
            <div>
              <label className="block text-xs font-semibold text-[#D1D5DB]">
                Type de signalement
              </label>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    { id: 'missing_anime', label: 'Animé manquant' },
                    { id: 'unavailable_anime', label: 'Animé indisponible' },
                    { id: 'broken_episode', label: 'Lien cassé' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setKind(opt.id)}
                    className={`min-h-[38px] rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                      kind === opt.id
                        ? 'border-[#F97316] bg-[#191F2E] text-[#FB923C]'
                        : 'border-white/[0.08] bg-[#0B0D12] text-[#9CA3AF] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor="report-anime-title"
                className="block text-xs font-semibold text-[#D1D5DB]"
              >
                Titre de l’animé
              </label>
              <input
                id="report-anime-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex. Solo Leveling, Blue Lock, Hajime no Ippo…"
                className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="report-lang"
                  className="block text-xs font-semibold text-[#D1D5DB]"
                >
                  Langue souhaitée
                </label>
                <select
                  id="report-lang"
                  value={lang}
                  onChange={(e) => setLang(e.target.value as LanguageMode | '')}
                  className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3 text-xs font-semibold text-[#F4F5F7] focus:border-[#F97316] focus:outline-none"
                >
                  <option value="">VF ou VOSTFR</option>
                  <option value="VF">VF</option>
                  <option value="VOSTFR">VOSTFR</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="report-ep"
                  className="block text-xs font-semibold text-[#D1D5DB]"
                >
                  Épisode (optionnel)
                </label>
                <input
                  id="report-ep"
                  type="number"
                  min={1}
                  max={5000}
                  value={episodeInput}
                  onChange={(e) => setEpisodeInput(e.target.value)}
                  placeholder="Ex. 12"
                  className="mt-1.5 h-11 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 text-sm text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none tabular-nums"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="report-note"
                className="block text-xs font-semibold text-[#D1D5DB]"
              >
                Précision (optionnel)
              </label>
              <textarea
                id="report-note"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Saison recherchée, lecteur bloqué, épisode introuvable…"
                className="mt-1.5 w-full rounded-lg border border-white/10 bg-[#0B0D12] px-3.5 py-2.5 text-sm text-[#F4F5F7] placeholder:text-[#6B7280] focus:border-[#F97316] focus:outline-none"
              />
            </div>

            {error && <p className="text-xs font-medium text-[#FCA5A5]">{error}</p>}

            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] rounded-lg px-4 py-2 text-xs font-semibold text-[#9CA3AF] hover:text-white"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#F97316] px-5 py-2 text-sm font-bold text-[#0B0D12] hover:bg-[#FB923C] disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{submitting ? 'Envoi…' : 'Envoyer le signalement'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
