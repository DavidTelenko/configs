type SubExtensionId =
  | "classicFont"
  | "inlineControls"
  | "keybindings"
  | "contentBlocker"
  | "logarithmicVolume";

type FontPresetId = "roboto" | "system" | "inter";
type ShortsRedirectMode = "home" | "watch";

interface SubExtensionMeta {
  id: SubExtensionId;
  name: string;
  shortDescription: string;
  subtitle: string;
  icon: string;
}

interface KeybindingCategory {
  id: string;
  label: string;
}

interface KeybindingAction {
  id: string;
  category: string;
  label: string;
  defaults: string[];
  noRepeat?: boolean;
  globalPage?: boolean;
}

interface ClassicFontConfig {
  enabled: boolean;
  fontPreset: FontPresetId;
  excludeCaptions: boolean;
  excludeCode: boolean;
}

interface InlineControlsConfig {
  enabled: boolean;
  enableDefaultView: boolean;
  enableTheaterView: boolean;
  hideIdleScrubber: boolean;
  continuousGradient: boolean;
}

interface KeybindingsConfig {
  enabled: boolean;
  volumeStep: number;
  showOsd: boolean;
  bindings: Record<string, string[]>;
}

interface ContentBlockerConfig {
  enabled: boolean;
  blockShorts: boolean;
  shortsRedirect: ShortsRedirectMode;
  blockPlayables: boolean;
}

interface LogarithmicVolumeConfig {
  enabled: boolean;
  dynamicRangeDb: number;
  preserveNormalization: boolean;
}

interface YTSuiteConfig {
  classicFont: ClassicFontConfig;
  inlineControls: InlineControlsConfig;
  keybindings: KeybindingsConfig;
  contentBlocker: ContentBlockerConfig;
  logarithmicVolume: LogarithmicVolumeConfig;
}

interface SubConfigMap {
  classicFont: ClassicFontConfig;
  inlineControls: InlineControlsConfig;
  keybindings: KeybindingsConfig;
  contentBlocker: ContentBlockerConfig;
  logarithmicVolume: LogarithmicVolumeConfig;
}

interface KeyEventLike {
  key?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

interface KeybindExecuteDetail {
  actionId: string;
  volumeStep?: number;
  showOsd?: boolean;
}

interface SuiteConfigBroadcastDetail {
  logarithmicVolume: LogarithmicVolumeConfig;
}

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface GradientStop extends RgbaColor {
  pos: number;
}

interface ParsedLinearGradient {
  direction: string;
  stops: GradientStop[];
}

interface YTSuiteConfigApi {
  STORAGE_KEYS: readonly SubExtensionId[];
  LOCAL_CACHE_KEY: string;
  SUB_EXTENSIONS: readonly SubExtensionMeta[];
  FONT_PRESETS: Record<FontPresetId, string>;
  CATEGORIES: readonly KeybindingCategory[];
  ACTIONS: readonly KeybindingAction[];
  getDefaultBindings(): Record<string, string[]>;
  getDefaultSubConfig<K extends SubExtensionId>(id: K): SubConfigMap[K];
  getDefaultConfig(): YTSuiteConfig;
  mergeBindings(saved: unknown): Record<string, string[]>;
  mergeSubConfig<K extends SubExtensionId>(id: K, saved: unknown): SubConfigMap[K];
  mergeConfig(saved: unknown): YTSuiteConfig;
  serializeKeyEvent(event: KeyEventLike | null | undefined): string | null;
  formatBinding(binding: string): string;
  linearToLogGain(x: number, dynamicRangeDb?: number): number;
  logGainToLinear(gain: number, dynamicRangeDb?: number): number;
  gainToDb(gain: number): number;
  resolveBlockedUrl(
    pathname: string,
    search: string,
    blockerConfig: ContentBlockerConfig | null | undefined
  ): string | null;
}

interface MediaVolumeTarget {
  volume: number;
  closest?: (selector: string) => unknown;
}

interface MediaCtorLike {
  prototype: MediaVolumeTarget;
}

interface DocumentQueryLike {
  querySelectorAll(selector: string): Iterable<MediaVolumeTarget>;
}

interface EventListenerHostLike {
  addEventListener(
    type: string,
    listener: (event: { detail?: Partial<SuiteConfigBroadcastDetail> }) => void
  ): void;
}

interface LogarithmicVolumeHook {
  getConfig(): LogarithmicVolumeConfig;
  applyConfig(nextCfg: unknown): void;
  reapplyAll(): void;
  linearToLogGain(x: number, dynamicRangeDb?: number): number;
  computeActualVolume(
    logical: number,
    playerVolumePct: number,
    cfg: LogarithmicVolumeConfig | null | undefined
  ): number;
  getLogicalVolume(el: MediaVolumeTarget): number;
  getActualVolume(el: MediaVolumeTarget): number;
}

interface LogarithmicVolumeTestApi {
  linearToLogGain(x: number, dynamicRangeDb?: number): number;
  computeActualVolume(
    logical: number,
    playerVolumePct: number,
    cfg: LogarithmicVolumeConfig | null | undefined
  ): number;
  sanitizeConfig(raw: unknown): LogarithmicVolumeConfig;
  installHook(
    MediaCtor: MediaCtorLike | undefined,
    doc: DocumentQueryLike | undefined,
    win: EventListenerHostLike | undefined
  ): LogarithmicVolumeHook | null;
}

interface InlineControlsPureApi {
  parseLinearGradient(cssValue: string): ParsedLinearGradient | null;
  interpolateGradientColor(stops: readonly GradientStop[], t: number): RgbaColor;
  sliceLinearGradient(
    parsed: ParsedLinearGradient | null,
    start: number,
    end: number
  ): string | null;
  parseScaleX(transformStr: string | null | undefined): number;
}

interface YTSuiteModule<T> {
  apply(nextConfig: T): void;
}

interface YTSuiteModulesRegistry {
  classicFont?: YTSuiteModule<ClassicFontConfig> & {
    buildFontCss(cfg: ClassicFontConfig): string;
  };
  inlineControls?: YTSuiteModule<InlineControlsConfig> & InlineControlsPureApi;
  keybindings?: YTSuiteModule<KeybindingsConfig>;
  contentBlocker?: YTSuiteModule<ContentBlockerConfig>;
}

declare var YTSuiteConfig: YTSuiteConfigApi;
declare var YTSuiteModules: YTSuiteModulesRegistry | undefined;
declare var __ytSuiteLogVol: LogarithmicVolumeHook | null | undefined;
declare var __ytSuiteLogVolApi: LogarithmicVolumeTestApi | undefined;
declare var __ytSuiteInlineControlsApi: InlineControlsPureApi | undefined;
