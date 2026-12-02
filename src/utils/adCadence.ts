export interface WatchAdCadenceState {
  hasShownInitialAd: boolean;
  episodesWatchedSinceAd: number;
  lastAdAnimeId: string | null;
  lastAdEpisodeNumber: number | null;
}

export const WATCH_AD_EPISODE_INTERVAL = 6;

export function createInitialWatchAdState(): WatchAdCadenceState {
  return {
    hasShownInitialAd: false,
    episodesWatchedSinceAd: 0,
    lastAdAnimeId: null,
    lastAdEpisodeNumber: null,
  };
}

/**
 * Returns true when an ad must be shown before watching:
 * - On the very first video watch (e.g., Episode 1)
 * - Whenever the user advances by 6 episodes since the last ad
 *   (either 6 watched episodes later, or jumping >= 6 episodes ahead on the same anime).
 */
export function shouldShowWatchAd(
  state: WatchAdCadenceState,
  animeId: string,
  episodeNumber: number
): boolean {
  if (!state.hasShownInitialAd) {
    return true;
  }

  const cleanId = animeId.trim().toLowerCase();
  if (
    state.lastAdAnimeId === cleanId &&
    state.lastAdEpisodeNumber !== null &&
    Math.abs(episodeNumber - state.lastAdEpisodeNumber) >= WATCH_AD_EPISODE_INTERVAL
  ) {
    return true;
  }

  // e.g. Ep 1 had Ad (episodesWatchedSinceAd=0), Ep 2..6 increment 1..5, Ep 7 (6th advance) triggers Ad
  return state.episodesWatchedSinceAd + 1 >= WATCH_AD_EPISODE_INTERVAL;
}

export function recordWatchAdShown(
  _state: WatchAdCadenceState,
  animeId: string,
  episodeNumber: number
): WatchAdCadenceState {
  return {
    hasShownInitialAd: true,
    episodesWatchedSinceAd: 0,
    lastAdAnimeId: animeId.trim().toLowerCase(),
    lastAdEpisodeNumber: Math.floor(episodeNumber),
  };
}

export function recordWatchWithoutAd(
  state: WatchAdCadenceState
): WatchAdCadenceState {
  return {
    ...state,
    hasShownInitialAd: true,
    episodesWatchedSinceAd: state.episodesWatchedSinceAd + 1,
  };
}
