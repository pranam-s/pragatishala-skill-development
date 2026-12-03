import { createSystem, defaultConfig, defineConfig } from "@chakra-ui/react";

/**
 * PragatiShala warm editorial design system.
 *
 * Light-first warm paper palette with WCAG AA+ contrast across all text,
 * surfaces, interactive controls, and status indicators.
 */
const config = defineConfig({
  theme: {
    tokens: {
      fonts: {
        heading: { value: "'Fraunces', Georgia, 'Times New Roman', serif" },
        body: {
          value:
            "'Plus Jakarta Sans Variable', 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
        },
        mono: {
          value: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
        },
      },
      colors: {
        brand: {
          50: { value: "#FDF3EF" },
          100: { value: "#FAE3DA" },
          200: { value: "#F4C4B2" },
          300: { value: "#EB9E82" },
          400: { value: "#DC6E47" },
          500: { value: "#B8421B" },
          600: { value: "#9A3412" },
          700: { value: "#7C2D12" },
          800: { value: "#622410" },
          900: { value: "#4A1B0C" },
          950: { value: "#2D0F06" },
        },
        forest: {
          50: { value: "#ECF7F5" },
          100: { value: "#D1ECE8" },
          200: { value: "#A5D8D0" },
          300: { value: "#6FBDB2" },
          400: { value: "#3D9B8F" },
          500: { value: "#0F5E59" },
          600: { value: "#0C4C48" },
          700: { value: "#093B38" },
          800: { value: "#072D2B" },
          900: { value: "#041F1D" },
          950: { value: "#021210" },
        },
        paper: {
          50: { value: "#FAF7F2" },
          100: { value: "#F3EDE3" },
          200: { value: "#E4DDD2" },
          300: { value: "#CEC3B2" },
        },
        ink: {
          900: { value: "#17212B" },
          600: { value: "#4E5B66" },
        },
      },
    },
    semanticTokens: {
      colors: {
        bg: {
          DEFAULT: { value: "#FAF7F2" },
          subtle: { value: "#F3EDE3" },
          muted: { value: "#F3EDE3" },
          emphasized: { value: "#F3EDE3" },
          panel: { value: "#FFFFFF" },
        },
        fg: {
          DEFAULT: { value: "#17212B" },
          muted: { value: "#4E5B66" },
          error: { value: "#B91C1C" },
          success: { value: "#0F5E59" },
        },
        border: {
          DEFAULT: { value: "#E4DDD2" },
          subtle: { value: "#E4DDD2" },
          emphasized: { value: "#CEC3B2" },
        },
        brand: {
          solid: { value: "{colors.brand.500}" },
          contrast: { value: "#FFFFFF" },
          fg: { value: "{colors.brand.600}" },
          muted: { value: "{colors.brand.100}" },
          subtle: { value: "{colors.brand.50}" },
          emphasized: { value: "{colors.brand.200}" },
          focusRing: { value: "{colors.brand.500}" },
        },
        forest: {
          solid: { value: "{colors.forest.500}" },
          contrast: { value: "#FFFFFF" },
          fg: { value: "{colors.forest.600}" },
          muted: { value: "{colors.forest.100}" },
          subtle: { value: "{colors.forest.50}" },
          emphasized: { value: "{colors.forest.200}" },
          focusRing: { value: "{colors.forest.500}" },
        },
      },
    },
  },
});

export const system = createSystem(defaultConfig, config);
