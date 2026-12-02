/**
 * PostCSS plugin: Windows 7 & Legacy Browser CSS Compatibility
 *
 * Tailwind CSS v4 outputs modern CSS features that fail on Windows 7 browsers
 * (Chrome 109 / Edge 109 is the final Chromium on Windows 7; Firefox 115 ESR):
 *   1. oklch() colors (Chrome 111+) -> converted to standard rgb()/rgba()
 *   2. color-mix(in oklab, ... P%, transparent) (Chrome 111+) -> converted to rgba()
 *   3. @layer cascade layers (Chrome 99+, Firefox 97+) -> unwrapped in source order
 *   4. Modern space-separated rgb(r g b / a) (Chrome 65+) -> legacy rgba(r, g, b, a)
 *   5. dvh/svh/lvh units (Chrome 108+) -> prepend vh fallback declaration
 */

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function linearToSrgb(c) {
  const clamped = clamp01(c);
  if (clamped <= 0.0031308) {
    return Math.round(clamped * 12.92 * 255);
  }
  return Math.round((1.055 * Math.pow(clamped, 1 / 2.4) - 0.055) * 255);
}

/**
 * Convert OKLCH (L in 0..1, C >= 0, H in degrees) to [r, g, b] (0..255)
 * Per CSS Color Level 4 specification.
 */
function oklchToRgb(L, C, H) {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const rLin = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

  return [linearToSrgb(rLin), linearToSrgb(gLin), linearToSrgb(bLin)];
}

function parseAlpha(alphaStr) {
  if (!alphaStr) return 1;
  const trimmed = alphaStr.trim();
  if (trimmed.endsWith('%')) {
    return clamp01(parseFloat(trimmed) / 100);
  }
  return clamp01(parseFloat(trimmed));
}

function formatRgb(r, g, b, a = 1) {
  if (a >= 0.9999) {
    return `rgb(${r}, ${g}, ${b})`;
  }
  const alpha = Math.round(a * 10000) / 10000;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Replace all oklch(...) occurrences in a CSS value string with rgb()/rgba()
 */
function convertOklchInValue(value) {
  if (!value || !value.includes('oklch(')) return value;
  return value.replace(
    /oklch\(\s*([+-]?(?:\d+\.?\d*|\.\d+)%?)\s+([+-]?(?:\d+\.?\d*|\.\d+))\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)?)(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+)%?))?\s*\)/gi,
    (match, lRaw, cRaw, hRaw, aRaw) => {
      let L = parseFloat(lRaw);
      if (lRaw.endsWith('%')) L = L / 100;
      const C = parseFloat(cRaw);
      let H = parseFloat(hRaw);
      if (hRaw.endsWith('rad')) H = (H * 180) / Math.PI;
      else if (hRaw.endsWith('grad')) H = H * 0.9;
      else if (hRaw.endsWith('turn')) H = H * 360;

      if (Number.isNaN(L) || Number.isNaN(C) || Number.isNaN(H)) return match;
      const [r, g, b] = oklchToRgb(L, C, H);
      const alpha = aRaw ? parseAlpha(aRaw) : 1;
      return formatRgb(r, g, b, alpha);
    }
  );
}

/**
 * Parse a hex or rgb()/rgba() color string into [r, g, b, a] or null
 */
function parseSimpleColor(str) {
  if (!str) return null;
  const s = str.trim().toLowerCase();
  if (s === '#fff' || s === 'white') return [255, 255, 255, 1];
  if (s === '#000' || s === 'black') return [0, 0, 0, 1];

  const hex3 = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (hex3) {
    return [
      parseInt(hex3[1] + hex3[1], 16),
      parseInt(hex3[2] + hex3[2], 16),
      parseInt(hex3[3] + hex3[3], 16),
      1,
    ];
  }
  const hex6 = s.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (hex6) {
    return [
      parseInt(hex6[1], 16),
      parseInt(hex6[2], 16),
      parseInt(hex6[3], 16),
      1,
    ];
  }
  const rgbComma = s.match(
    /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)%?))?\s*\)$/i
  );
  if (rgbComma) {
    return [
      parseInt(rgbComma[1], 10),
      parseInt(rgbComma[2], 10),
      parseInt(rgbComma[3], 10),
      rgbComma[4] ? parseAlpha(rgbComma[4]) : 1,
    ];
  }
  const rgbSpace = s.match(
    /^rgba?\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+)%?))?\s*\)$/i
  );
  if (rgbSpace) {
    return [
      parseInt(rgbSpace[1], 10),
      parseInt(rgbSpace[2], 10),
      parseInt(rgbSpace[3], 10),
      rgbSpace[4] ? parseAlpha(rgbSpace[4]) : 1,
    ];
  }
  return null;
}

/**
 * Resolve color-mix(in oklab|srgb, <color> <pct>%, transparent) to rgba(r, g, b, a)
 */
function convertColorMixInValue(value, colorVars) {
  if (!value || !value.includes('color-mix(')) return value;

  // Match: color-mix(in <space>, <colorExpr> <pct>%, transparent)
  return value.replace(
    /color-mix\(\s*in\s+(?:oklab|oklch|srgb|lab)\s*,\s*(var\(--[a-zA-Z0-9_-]+\)|#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|white|black)\s+([+-]?(?:\d+\.?\d*|\.\d+))%\s*,\s*transparent\s*\)/gi,
    (match, colorToken, pctRaw) => {
      const pct = parseFloat(pctRaw);
      if (Number.isNaN(pct)) return match;
      let resolved = colorToken.trim();
      const varMatch = resolved.match(/^var\((--[a-zA-Z0-9_-]+)\)$/);
      if (varMatch) {
        const lookedUp = colorVars.get(varMatch[1]);
        if (!lookedUp) return match;
        resolved = lookedUp;
      }
      const parsed = parseSimpleColor(resolved);
      if (!parsed) return match;
      const [r, g, b, baseA] = parsed;
      const finalAlpha = clamp01(baseA * (pct / 100));
      return formatRgb(r, g, b, finalAlpha);
    }
  );
}

/**
 * Convert modern space-separated rgb(r g b / a) to legacy rgba(r, g, b, a)
 */
function convertModernRgbSyntax(value) {
  if (!value || !/rgba?\(/i.test(value)) return value;
  return value.replace(
    /rgba?\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+)%?)\s*\)/gi,
    (_, r, g, b, a) => formatRgb(parseInt(r, 10), parseInt(g, 10), parseInt(b, 10), parseAlpha(a))
  );
}

const postcssWin7Compat = () => {
  return {
    postcssPlugin: 'postcss-win7-compat',
    OnceExit(root) {
      const colorVars = new Map();

      // Pass 1: Convert oklch() -> rgb()/rgba() and collect color custom properties
      root.walkDecls((decl) => {
        if (decl.value.includes('oklch(')) {
          decl.value = convertOklchInValue(decl.value);
        }
        if (decl.prop.startsWith('--')) {
          const parsed = parseSimpleColor(decl.value);
          if (parsed) {
            colorVars.set(decl.prop, decl.value);
          }
        }
      });

      // Pass 2: Convert color-mix() and modern space-separated rgb() syntax,
      // and unwrap @supports (color: color-mix(...)) blocks whose declarations were resolved
      root.walkAtRules('supports', (atRule) => {
        if (/color-mix\(/i.test(atRule.params)) {
          let allResolved = true;
          atRule.walkDecls((decl) => {
            if (decl.value.includes('color-mix(')) {
              const converted = convertColorMixInValue(decl.value, colorVars);
              decl.value = converted;
              if (converted.includes('color-mix(')) {
                allResolved = false;
              }
            }
          });
          if (allResolved && atRule.nodes && atRule.nodes.length > 0) {
            atRule.replaceWith(atRule.nodes);
          }
        }
      });

      // Pass 3: Convert any remaining color-mix(), modern rgb(), and add vh fallback for dvh/svh/lvh
      root.walkDecls((decl) => {
        if (decl.value.includes('color-mix(')) {
          decl.value = convertColorMixInValue(decl.value, colorVars);
        }
        if (/rgba?\(/i.test(decl.value)) {
          decl.value = convertModernRgbSyntax(decl.value);
        }
        if (/\d+(?:d|s|l)vh\b/i.test(decl.value)) {
          const fallbackVal = decl.value.replace(/(\d+)(?:d|s|l)vh\b/gi, '$1vh');
          if (fallbackVal !== decl.value) {
            decl.cloneBefore({ value: fallbackVal });
          }
        }
      });

      // Pass 4: Unwrap @layer blocks so Chrome < 99 and Firefox < 97 on Windows 7 read all Tailwind rules
      root.walkAtRules('layer', (atRule) => {
        if (!atRule.nodes || atRule.nodes.length === 0) {
          atRule.remove();
        } else {
          atRule.replaceWith(atRule.nodes);
        }
      });
    },
  };
};

postcssWin7Compat.postcss = true;

module.exports = postcssWin7Compat;
