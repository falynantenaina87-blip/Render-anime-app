import { Download, Film, Flame, Home, Search } from 'lucide-react';
import type { NavTab } from '../types/stream';

interface HeaderProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onFocusSearch: () => void;
  downloadsCount: number;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string }> = [
  { id: 'discover', label: 'Découvrir' },
  { id: 'latest', label: 'Nouveautés' },
  { id: 'catalog', label: 'Catalogue' },
  { id: 'downloads', label: 'Téléchargements' },
];

export function Header({
  activeTab,
  onSelectTab,
  onFocusSearch,
  downloadsCount,
}: HeaderProps) {
  return (
    <>
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#0B0D12]/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between gap-8 px-4 sm:px-6 lg:h-16">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              onSelectTab('discover');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="font-display text-lg font-extrabold tracking-tight text-[#F4F5F7] whitespace-nowrap shrink-0"
          >
            StreamApp
          </a>

          <nav
            aria-label="Navigation principale"
            className="hidden md:flex items-center gap-6 text-sm font-medium"
          >
            {NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              const label =
                item.id === 'downloads' && downloadsCount > 0
                  ? `${item.label} (${downloadsCount})`
                  : item.label;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`relative py-2 transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'text-[#F4F5F7]'
                      : 'text-[#9CA3AF] hover:text-[#F4F5F7]'
                  }`}
                >
                  {label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 -bottom-[1px] h-0.5 bg-[#F97316]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={onFocusSearch}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#F97316] px-4 py-2 text-xs font-semibold text-[#0B0D12] transition-colors hover:bg-[#FB923C] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F97316] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B0D12]"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Rechercher</span>
            </button>
          </div>
        </div>
      </header>

      <nav
        aria-label="Navigation mobile"
        className="fixed bottom-0 left-0 right-0 z-30 grid h-14 grid-cols-4 border-t border-white/[0.08] bg-[#0B0D12]/95 backdrop-blur-md md:hidden"
      >
        <button
          type="button"
          onClick={() => onSelectTab('discover')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            activeTab === 'discover' ? 'text-[#F97316]' : 'text-[#9CA3AF]'
          }`}
        >
          <Home className="h-4 w-4" aria-hidden="true" />
          <span className="whitespace-nowrap">Découvrir</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('latest')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            activeTab === 'latest' ? 'text-[#F97316]' : 'text-[#9CA3AF]'
          }`}
        >
          <Flame className="h-4 w-4" aria-hidden="true" />
          <span className="whitespace-nowrap">Nouveautés</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('catalog')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            activeTab === 'catalog' ? 'text-[#F97316]' : 'text-[#9CA3AF]'
          }`}
        >
          <Film className="h-4 w-4" aria-hidden="true" />
          <span className="whitespace-nowrap">Catalogue</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('downloads')}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            activeTab === 'downloads' ? 'text-[#F97316]' : 'text-[#9CA3AF]'
          }`}
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          <span className="whitespace-nowrap tabular-nums">
            Mes MP4{downloadsCount > 0 ? ` (${downloadsCount})` : ''}
          </span>
        </button>
      </nav>
    </>
  );
}
