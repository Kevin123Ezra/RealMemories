---
name: "Moments — Obsidian Editorial"
description: "A stark, pitch-black editorial design system pairing Didone serif wordmarks with tracked geometric sans-serif typography and hairline architectural framing."
---

## Overview

**Moments** is a private digital archive and curated collection space. Its interface evokes the quiet authority of a contemporary photography gallery after hours: deep obsidian surfaces, generous negative space, and crisp typographic contrast without decorative clutter.

- **Style:** Minimalist Editorial Dark
- **Personality:** Intimate, refined, unhurried, and discreet
- **Audience:** Collectors, curators, and invited members entering a private visual space

## Colors

The palette is anchored in near-black obsidian surfaces (`#08080A` and `#0E0E10`) that preserve the stark black aesthetic of the brand while preventing light-text halation. Pure white (`#FFFFFF`) is reserved for the primary call to action and active focus indicators, creating unmistakable visual hierarchy.

- **Surface & Containers:** Deep neutral blacks step outward subtly (`#08080A` → `#0E0E10` → `#141416`) to separate the authentication frame from the canvas without heavy shadows or bright borders.
- **Primary:** Stark `#FFFFFF` with `#08080A` foreground text for primary actions (`ENTER SPACE`).
- **Text & Muted Roles:** Crisp off-white (`#F4F4F5`) for primary copy, cool zinc (`#A1A1AA`) for secondary labels and links, and subtle `#27272A` hairlines for resting input rules.

```yaml
colors:
  primary: "#FFFFFF"
  on-primary: "#08080A"
  primary-container: "#18181B"
  on-primary-container: "#E4E4E7"
  secondary: "#A1A1AA"
  on-secondary: "#08080A"
  secondary-container: "#1E1E22"
  on-secondary-container: "#D4D4D8"
  surface: "#08080A"
  surface-container-lowest: "#050506"
  surface-container-low: "#0E0E10"
  surface-container: "#141416"
  surface-container-high: "#1C1C1F"
  on-surface: "#F4F4F5"
  on-surface-variant: "#A1A1AA"
  outline: "#71717A"
  outline-variant: "#27272A"
  error: "#FFB4AB"
  on-error: "#690005"
  error-container: "#410002"
  on-error-container: "#FFDAD6"
  success: "#A7F3D0"
  on-success: "#022C22"
```

## Typography

A high-contrast pairing balances editorial warmth with architectural precision. **Playfair Display** (italic for the brand wordmark) brings gallery-grade sophistication to display headlines. **Raleway** handles all functional UI copy, tracked-out uppercase micro-labels, and form inputs with clean geometric clarity. **Red Hat Mono** is reserved for technical metadata, invite codes, or session timestamps.

```yaml
typography:
  display-lg:
    fontFamily: "Playfair Display"
    fontSize: 48px
    fontWeight: 400
    lineHeight: 56px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Playfair Display"
    fontSize: 32px
    fontWeight: 400
    lineHeight: 40px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Playfair Display"
    fontSize: 36px
    fontWeight: 400
    lineHeight: 44px
    letterSpacing: -0.25px
  headline-lg-mobile:
    fontFamily: "Playfair Display"
    fontSize: 28px
    fontWeight: 400
    lineHeight: 36px
    letterSpacing: -0.2px
  headline-sm:
    fontFamily: "Raleway"
    fontSize: 20px
    fontWeight: 500
    lineHeight: 28px
    letterSpacing: 0.5px
  title-md:
    fontFamily: "Raleway"
    fontSize: 16px
    fontWeight: 500
    lineHeight: 24px
    letterSpacing: 0.2px
  body-md:
    fontFamily: "Raleway"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0.25px
  body-sm:
    fontFamily: "Raleway"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0.3px
  label-lg:
    fontFamily: "Raleway"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 2.5px
  label-md:
    fontFamily: "Raleway"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 2px
  label-sm:
    fontFamily: "Raleway"
    fontSize: 10px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 1.8px
  mono-sm:
    fontFamily: "Red Hat Mono"
    fontSize: 11px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0.4px
```

## Layout & Spacing

The layout centers a single, focused column (`max-w-[420px]`) within a full-viewport canvas (`min-h-screen`), leaving generous obsidian breathing room around the form. A strict 4px/8px spacing grid governs internal padding and vertical rhythm.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 48px
  page-margin: 24px
```

## Elevation & Depth

Elevation is expressed through **low-contrast tonal steps and hairline rules**, never drop shadows or blurred glassmorphism. The authentication container sits on `surface-container-low` (`#0E0E10`) framed by a `1px` `outline-variant` (`#27272A`) border against the `#08080A` canvas, giving the form architectural grounding without breaking the pitch-black mood.

## Shapes

Sharp, architectural edges define the brand. Primary buttons and underline inputs use `0px` (`none`) or subtle `2px` (`sm`) corners to echo gallery plaques and archival prints, avoiding soft pill shapes.

```yaml
rounded:
  none: 0px
  sm: 2px
  DEFAULT: 2px
  md: 4px
  lg: 8px
  full: 9999px
```

## Motion & Micro-interaction

Transitions are restrained and crisp. Input underlines brighten from `outline-variant` to `primary` over `150ms`, and the primary button shifts subtly in opacity on hover without layout movement.

```yaml
motion:
  state-change:
    duration: 150ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 280ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## Voice & Content Strategy

- **Tone of voice:** Quiet, assured, and minimal. No marketing buzzwords or exclamation marks.
- **Capitalisation:** Tracked-out uppercase for collection subtitles, field labels, and primary CTA (`PRIVATE COLLECTION`, `ENTER SPACE`); sentence case for helper links and status messages.
- **Action labels:** Direct and evocative (`Enter Space`, `Request Access`, `Recover Access`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Input Field** → `@components/input-field.html` — `input-field-text`, `input-field-icon`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
