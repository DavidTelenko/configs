interface YouTubePlayerElement extends HTMLElement {
  getVolume?: () => number;
  setVolume?: (volume: number) => void;
  isMuted?: () => boolean;
  mute?: () => void;
  unMute?: () => void;
  getDuration?: () => number;
  getCurrentTime?: () => number;
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void;
  getPlayerState?: () => number;
  playVideo?: () => void;
  pauseVideo?: () => void;
  getAvailablePlaybackRates?: () => number[];
  getPlaybackRate?: () => number;
  setPlaybackRate?: (rate: number) => void;
  previousVideo?: () => void;
  nextVideo?: () => void;
  toggleFullscreen?: () => void;
  toggleSubtitles?: () => void;
}

interface Window {
  YTSuiteConfig: YTSuiteConfigApi;
  YTSuiteModules?: YTSuiteModulesRegistry;
  __ytSuiteLogVol?: LogarithmicVolumeHook | null;
  __ytSuiteLogVolApi?: LogarithmicVolumeTestApi;
  __ytSuiteInlineControlsApi?: InlineControlsPureApi;
}
