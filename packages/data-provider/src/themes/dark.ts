import type { IThemeRGB } from './types';

/**
 * Dark theme
 * RGB values extracted from the existing dark mode CSS variables
 */
export const darkTheme: IThemeRGB = {
  // Text colors
  'rgb-text-primary': '255 255 255', // #ffffff (Synapse brand)
  'rgb-text-secondary': '166 173 172', // #a6adac (Synapse brand)
  'rgb-text-secondary-alt': '138 146 145', // #8a9291 (Synapse brand)
  'rgb-text-tertiary': '153 150 150', // #999696 (gray-400)
  'rgb-text-muted': '179 182 189', // #b3b6bd (Click UI text.muted)
  'rgb-badge-label': '255 255 255', // Synapse brand, matching text-primary
  'rgb-text-warning': '245 158 11', // #f59e0b (amber-500)
  'rgb-text-destructive': '248 113 113', // #f87171 (red-400)
  'rgb-shimmer-base': '255 255 255', // #ffffff, carried at 0.8 alpha
  'rgb-shimmer-dip': '179 179 179', // #b3b3b3

  // Link and accent colors
  'rgb-link': '96 165 250', // #60a5fa (blue-400)
  'rgb-link-hover': '147 197 253', // #93c5fd (blue-300)
  'rgb-link-visited': '192 132 252', // #c084fc (purple-400)
  'rgb-link-prose': '255 255 255', // Synapse brand, matching text-primary
  'rgb-accent-primary': '244 121 72', // #f47948 (Synapse brand)
  'rgb-accent-primary-hover': '246 139 96', // #f68b60 (Synapse brand)

  // Sign-in and registration pages
  'rgb-auth-background': '1 19 24', // #011318
  'rgb-auth-surface': '3 25 30', // #03191e
  'rgb-auth-surface-alt': '7 32 37', // #072025
  'rgb-auth-border': '87 115 117', // #577375
  'rgb-auth-text': '255 255 255', // #ffffff
  'rgb-auth-muted': '184 196 195', // #b8c4c3
  'rgb-auth-decoration': '53 191 186', // #35bfba

  // Ring colors (not defined in dark mode, using default)
  'rgb-ring-primary': '89 89 89', // #595959 (gray-500)
  'rgb-focus-outline': '255 255 255', // #ffffff
  'rgb-focus-control': '255 255 255', // Synapse brand, matching text-primary

  // Header colors
  'rgb-header-primary': '37 41 42', // #25292a (Synapse brand)
  'rgb-header-hover': '48 54 58', // #30363a (Synapse brand)
  'rgb-header-button-hover': '37 41 42', // #25292a (Synapse brand)

  // Surface colors
  'rgb-surface-active': '58 65 69', // #3a4145 (Synapse brand)
  'rgb-surface-active-alt': '37 41 42', // #25292a (Synapse brand)
  'rgb-surface-hover': '42 47 49', // #2a2f31 (Synapse brand)
  'rgb-surface-hover-alt': '48 54 58', // #30363a (Synapse brand)
  'rgb-surface-pressed': '42 47 49', // Synapse brand, the hover fill
  'rgb-surface-composer-hover': '48 54 58', // #30363a (Synapse brand)
  'rgb-surface-primary': '23 25 26', // #17191a (Synapse brand)
  'rgb-chart-widget-surface': '40 40 40', // #282828 (Click UI chart widget)
  'rgb-chart-widget-stroke': '50 50 50', // #323232 (Click UI chart widget)
  'rgb-surface-primary-alt': '28 31 32', // #1c1f20 (Synapse brand)
  'rgb-surface-primary-contrast': '28 31 32', // #1c1f20 (Synapse brand)
  'rgb-surface-secondary': '32 36 37', // #202425 (Synapse brand)
  'rgb-surface-secondary-alt': '37 41 42', // #25292a (Synapse brand)
  'rgb-surface-tertiary': '37 41 42', // #25292a (Synapse brand)
  'rgb-surface-tertiary-alt': '37 41 42', // #25292a (Synapse brand)
  'rgb-surface-dialog': '32 36 37', // #202425 (Synapse brand)
  'rgb-dialog-title': '255 255 255', // Synapse brand, matching text-primary
  'rgb-surface-overlay': '0 0 0', // #000 (black)
  'rgb-surface-media-overlay': '0 0 0', // #000 (black, over the user's media in both modes)
  'rgb-text-on-media': '255 255 255', // #fff (white)
  'rgb-surface-media-chip': '0 0 0', // #000 (black), carried at 0.65 alpha
  'rgb-surface-submit': '194 80 31', // #c2501f (Synapse brand)
  'rgb-surface-submit-hover': '175 69 25', // #af4519 (Synapse brand)
  'rgb-surface-destructive': '153 27 27', // #991b1b (red-800)
  'rgb-surface-destructive-hover': '127 29 29', // #7f1d1d (red-900)
  'rgb-surface-chat': '32 36 37', // #202425 (Synapse brand)
  'rgb-surface-code': '23 25 26', // Synapse brand
  'rgb-surface-code-body': '28 31 32', // Synapse brand
  'rgb-surface-code-inline': '48 54 58', // Synapse brand
  'rgb-prose-bullet': '58 65 69', // Synapse brand
  'rgb-prose-quote-bar': '58 65 69', // Synapse brand
  'rgb-surface-qr': '255 255 255', // #fff (white, so the code stays scannable)
  'rgb-surface-inverted': '255 255 255', // #fff (white)
  'rgb-surface-inverted-hover': '236 236 236', // #ececec (gray-100)
  'rgb-surface-inverted-pressed': '236 236 236', // #ececec (gray-100), the hover fill
  'rgb-button-primary': '255 255 255', // #fff (white, matching surface-inverted)
  'rgb-button-primary-hover': '236 236 236', // #ececec (gray-100, matching surface-inverted-hover)
  'rgb-text-inverted': '23 23 23', // #171717 (gray-850)
  'rgb-surface-fixed': '255 255 255', // #fff (white) — same in light + dark
  'rgb-surface-fixed-hover': '236 236 236', // #ececec (gray-100) — same in light + dark
  'rgb-text-fixed': '33 33 33', // #212121 (gray-800) — same in light + dark

  // Border colors
  'rgb-border-light': '48 54 58', // #30363a (Synapse brand)
  'rgb-border-medium': '58 65 69', // #3a4145 (Synapse brand)
  'rgb-border-medium-alt': '58 65 69', // #3a4145 (Synapse brand)
  'rgb-border-heavy': '78 87 92', // #4e575c (Synapse brand)
  'rgb-border-xheavy': '153 150 150', // #999696 (gray-400)
  'rgb-drawer-edge': '153 150 150', // #999696 (gray-400, matching border-xheavy)
  'rgb-border-destructive': '239 68 68', // #ef4444 (red-500)
  'rgb-border-control': '33 33 33', // #212121 (gray-800), the stock field edge
  'rgb-border-field-focus': '255 255 255', // Synapse brand, matching focus-control
  'rgb-focus-subtle': '78 87 92', // Synapse brand, matching border-heavy
  'rgb-field-fill': '23 25 26', // Synapse brand, matching surface-primary
  'rgb-field-text': '255 255 255', // Synapse brand, matching text-primary
  'rgb-surface-tooltip': '23 25 26', // Synapse brand, matching surface-primary
  'rgb-text-tooltip': '255 255 255', // Synapse brand, matching text-primary
  'rgb-alert-error-fill': '69 10 10', // matching status-error-subtle
  'rgb-alert-error-border': '153 27 27', // matching status-error-border
  'rgb-surface-canvas': '28 31 32', // Synapse brand, matching surface-primary-alt
  'rgb-surface-user-message': '37 41 42', // Synapse brand, matching surface-tertiary
  'rgb-surface-card': '32 36 37', // Synapse brand, matching surface-secondary
  'rgb-surface-card-hover': '37 41 42', // Synapse brand, matching surface-tertiary
  'rgb-surface-nav-hover': '37 41 42', // Synapse brand, matching surface-active-alt
  'rgb-surface-nav-selected': '37 41 42', // Synapse brand, matching surface-active-alt
  'rgb-surface-tab-selected': '37 41 42', // Synapse brand, matching surface-tertiary
  'rgb-surface-menu': '23 25 26', // Synapse brand, matching presentation
  'rgb-surface-popover': '32 36 37', // Synapse brand, matching surface-secondary
  'rgb-border-menu': '48 54 58', // Synapse brand, matching border-light
  'rgb-surface-composer': '32 36 37', // Synapse brand, matching surface-chat
  'rgb-surface-search': '32 36 37', // Synapse brand, matching surface-secondary
  'rgb-surface-sidebar': '28 31 32', // Synapse brand, matching surface-primary-alt
  'rgb-surface-disabled': '47 47 47', // #2f2f2f (gray-700)
  'rgb-text-disabled': '153 150 150', // #999696 (gray-400)
  'rgb-border-disabled': '57 57 57', // #393939 (gray-650)

  // Status colors
  'rgb-status-success': '110 231 183', // #6ee7b7 (green-300)
  'rgb-status-success-subtle': '2 44 34', // #022c22 (green-950)
  'rgb-status-success-border': '6 95 70', // #065f46 (green-800)
  /** Not `green-800` like its border twin: this fill also paints bare marks
   *  (selection checks, the version timeline rail, prompt chips) that have to
   *  clear 3:1 against the #212121 panel, and green-800 reached only 2.10:1
   *  there. Balanced instead, the same way light's `#02855e` is: 4.55:1 under
   *  the white `text-on-status` label and 3.54:1 against the panel. */
  'rgb-status-success-strong': '8 135 89', // #088759
  'rgb-status-info': '147 197 253', // #93c5fd (blue-300)
  'rgb-status-info-subtle': '23 37 84', // #172554 (blue-950)
  'rgb-status-info-border': '30 64 175', // #1e40af (blue-800)
  'rgb-status-info-strong': '66 66 66', // #424242 (gray-600)
  'rgb-status-warning': '252 211 77', // #fcd34d (amber-300)
  'rgb-status-warning-subtle': '69 26 3', // #451a03 (amber-950)
  'rgb-status-warning-border': '146 64 14', // #92400e (amber-800)
  'rgb-status-warning-strong': '146 64 14', // #92400e (amber-800)
  'rgb-status-error': '252 165 165', // #fca5a5 (red-300)
  'rgb-status-error-subtle': '69 10 10', // #450a0a (red-950)
  'rgb-status-error-border': '153 27 27', // #991b1b (red-800)
  'rgb-status-error-strong': '153 27 27', // #991b1b (red-800)
  'rgb-status-neutral': '205 205 205', // #cdcdcd (gray-300)
  'rgb-status-neutral-subtle': '33 33 33', // #212121 (gray-800)
  'rgb-status-neutral-border': '47 47 47', // #2f2f2f (gray-700)
  /** Verified mark. Not `status-info`'s `blue-300`, which is a text hue and
   *  leaves a white check at 1.35:1. The card it sits on is `surface-dialog`
   *  at rest and `surface-tertiary` (#2f2f2f) on hover, and that hover is the
   *  binding constraint: `#0b74d4` held the panel at 3.42:1 but fell to 2.85:1
   *  there. Both relationships are graphical (WCAG 1.4.11): 3.23:1 against the
   *  hover surface, 4.52:1 against the resting dialog, and 4.14:1 under the
   *  white `text-on-status` check. No hue clears 3:1 on #2f2f2f and 4.5:1
   *  under a white check at once — the check would have to stop being white. */
  'rgb-status-verified': '26 127 216', // #1a7fd8
  'rgb-text-on-status': '255 255 255', // #fff (white)

  // Brand colors
  'rgb-brand-purple': '108 196 188', // #6cc4bc (Synapse brand)
  'rgb-avatar-fill': '121 137 255', // #7989ff (the default avatar fill in every bundled theme)
  /** White, not the #ececec primary text: the glyph is a graphical object (WCAG 1.4.11) and
   *  #ececec held only 2.6:1 on the #7989ff fill, where white reaches 3.07:1. */
  'rgb-avatar-text': '255 255 255', // #ffffff
  'rgb-avatar-placeholder': '37 41 42', // Synapse brand, matching surface-tertiary
  'rgb-avatar-edge': '240 246 252', // #f0f6fc at 10%, a hairline that only shows against a dark page
  'rgb-illustration-subtle': '175 193 255', // #afc1ff
  'rgb-illustration': '121 137 255', // #7989ff
  'rgb-illustration-strong': '60 70 255', // #3c46ff
  'rgb-scrollbar-thumb': '255 255 255', // #ffffff
  'rgb-page-canvas': '23 25 26', // #17191a (Synapse brand, matching presentation)
  'rgb-select-fill': '255 255 255', // #ffffff
  'rgb-select-edge': '142 142 160', // #8e8ea0
  'rgb-button-neutral-border': '66 66 66', // #424242 (gray-600)
  'rgb-button-neutral-text': '255 255 240', // #fffff0
  'rgb-button-neutral-hover': '66 66 66', // #424242 (gray-600)
  'rgb-link-inline': '82 160 255', // #52a0ff
  'rgb-toast-edge': '67 90 111', // #435a6f
  'rgb-stroke-ink': '255 255 255', // #ffffff at 30%
  'rgb-file-document': '255 85 136', // #ff5588
  'rgb-file-sheet': '16 163 127', // #10a37f
  'rgb-file-code': '255 110 60', // #ff6e3c
  'rgb-file-artifact': '45 48 92', // #2d305c
  'rgb-file-audio': '255 107 53', // #ff6b35
  'rgb-file-video': '139 92 246', // #8b5cf6
  'rgb-file-generic': '0 0 255', // #0000ff
  'rgb-file-ink': '255 255 255', // #ffffff

  /** Code syntax highlighting, measured against the `surface-code` fill. The
   *  comment and meta values are the flattened equivalents of the alpha-blended
   *  whites this palette used before it was tokenized: 50% and 60% white over
   *  the #212121 code surface. */
  'rgb-syntax-text': '255 255 255', // #fff (white)
  'rgb-syntax-comment': '144 144 144', // #909090
  'rgb-syntax-meta': '166 166 166', // #a6a6a6
  'rgb-syntax-builtin': '233 149 12', // #e9950c
  'rgb-syntax-keyword': '49 151 212', // #3197d4
  'rgb-syntax-string': '0 166 125', // #00a67d
  'rgb-syntax-attr': '230 94 151', // #e65e97
  'rgb-syntax-title': '245 87 100', // #f55764

  /** Categorical series scale — the same eight hues stepped for the #212121
   *  surface: worst adjacent CVD ΔE 13.0, normal-vision ΔE 19.0, all ≥ 3:1.
   *  Slot 8 is muted rather than the light mode's saturated indigo because a
   *  slot also fills a badge chip under `text-on-status` white: #8c98e6 carried
   *  that glyph at only 2.71:1, this reads 3.66:1 and still clears 3.66:1 on
   *  every series surface. */
  'rgb-series-1': '9 140 238', // #098cee (cerulean)
  'rgb-series-2': '217 87 35', // #d95723 (orange)
  'rgb-series-3': '6 158 152', // #069e98 (aqua)
  'rgb-series-4': '200 133 12', // #c8850c (amber)
  'rgb-series-5': '213 82 130', // #d55282 (magenta)
  'rgb-series-6': '171 104 254', // #ab68fe (violet)
  'rgb-series-7': '80 167 49', // #50a731 (green)
  'rgb-series-8': '120 130 190', // #8082be (indigo)
  'rgb-category-icon-1': '9 140 238', // #098cee (matching series-1)
  'rgb-category-icon-2': '217 87 35', // #d95723 (matching series-2)
  'rgb-category-icon-4': '200 133 12', // #c8850c (matching series-4)
  'rgb-category-icon-5': '213 82 130', // #d55282 (matching series-5)
  'rgb-category-icon-6': '171 104 254', // #ab68fe (matching series-6)
  'rgb-category-icon-7': '80 167 49', // #50a731 (matching series-7)

  /** Unchecked switch track. 3.38:1 against the page and the `surface-primary`
   *  thumb, 5.74:1 against the checked `surface-inverted` track. */
  'rgb-switch-unchecked': '102 102 102', // #666666
  'rgb-switch-thumb': '13 13 13', // #0d0d0d (gray-900, matching surface-primary)
  'rgb-checkbox-fill': '23 25 26', // Synapse brand, matching surface-primary
  'rgb-table-header-text': '166 173 172', // Synapse brand, matching text-secondary
  'rgb-table-header-fill': '32 36 37', // Synapse brand, matching surface-dialog

  // Presentation
  'rgb-presentation': '23 25 26', // #17191a (Synapse brand)
};
