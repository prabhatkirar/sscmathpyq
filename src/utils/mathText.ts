const SUPERSCRIPT_MAP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
};

const SUBSCRIPT_MAP: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
};

export function toUnicodeSuper(raw: string): string | null {
  let out = '';
  for (const ch of raw) {
    if (!SUPERSCRIPT_MAP[ch]) return null;
    out += SUPERSCRIPT_MAP[ch];
  }
  return out || null;
}

export function toUnicodeSub(raw: string): string | null {
  let out = '';
  for (const ch of raw) {
    if (!SUBSCRIPT_MAP[ch]) return null;
    out += SUBSCRIPT_MAP[ch];
  }
  return out || null;
}

export function normalizeEntitiesAndSymbols(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    // HTML entities & legacy OCR entities found across SSC math dataset
    .replace(/&nbsp;/gi, ' ')
    .replace(/&rupee;/gi, '₹')
    .replace(/&xot;/gi, '△')
    .replace(/&deg;/gi, '°')
    .replace(/&times;/gi, '×')
    .replace(/&divide;/gi, '÷')
    .replace(/&le;/gi, '≤')
    .replace(/&ge;/gi, '≥')
    .replace(/&ne;/gi, '≠')
    .replace(/&plusmn;/gi, '±')
    .replace(/&minus;/gi, '−')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&sub([0-9]);/gi, (_m, d: string) => SUBSCRIPT_MAP[d] ?? d)
    .replace(/&sup([0-9]);/gi, (_m, d: string) => SUPERSCRIPT_MAP[d] ?? d)
    // Unwrap math-mode $...$ without breaking currency like $2,000
    .replace(/\$((?=[^0-9\s]|[0-9]+[a-zA-Z\\^_=+\-×÷*/√()])[^$\n]{1,140}?)\$/g, '$1')
    // LaTeX delimiters & sizing commands
    .replace(/\\[()[\]]/g, '')
    .replace(/\\(?:left|right|displaystyle|textstyle)(?![a-zA-Z])/g, '')
    .replace(/\\(?:text|mathrm|mathbf|mathit)\{([^{}]*)\}/g, '$1')
    .replace(/\\overline\{([^{}]*)\}/g, '$1̄')
    // Degree artifacts (135^°, 135^\circ, 135^{\circ})
    .replace(/\^\s*\{\s*\\?circ\s*\}/gi, '°')
    .replace(/\^\s*\\?circ(?![a-zA-Z])/gi, '°')
    .replace(/\^\s*°/g, '°')
    // Truncated OCR LaTeX fragments
    .replace(/\\fra?\b(?![a-zA-Z{])/g, '')
    // Common LaTeX commands & operators (use negative lookahead instead of \b so subscripts like \theta_1 match)
    .replace(/\\times(?![a-zA-Z])/g, '×')
    .replace(/\\div(?:ide)?(?![a-zA-Z])/g, '÷')
    .replace(/\\cdot(?![a-zA-Z])/g, '·')
    .replace(/\\le(?:q)?(?![a-zA-Z])/g, '≤')
    .replace(/\\ge(?:q)?(?![a-zA-Z])/g, '≥')
    .replace(/\\ne(?:q)?(?![a-zA-Z])/g, '≠')
    .replace(/\\pm(?![a-zA-Z])/g, '±')
    .replace(/\\mp(?![a-zA-Z])/g, '∓')
    .replace(/\\approx(?![a-zA-Z])/g, '≈')
    .replace(/\\equiv(?![a-zA-Z])/g, '≡')
    .replace(/\\propto(?![a-zA-Z])/g, '∝')
    .replace(/\\infty(?![a-zA-Z])/g, '∞')
    .replace(/\\therefore(?![a-zA-Z])/g, '∴')
    .replace(/\\because(?![a-zA-Z])/g, '∵')
    .replace(/\\angle(?![a-zA-Z])/g, '∠')
    .replace(/\\triangle(?![a-zA-Z])/g, '△')
    .replace(/\\perp(?![a-zA-Z])/g, '⊥')
    .replace(/\\parallel(?![a-zA-Z])/g, '∥')
    .replace(/\\sim(?![a-zA-Z])/g, '∼')
    .replace(/\\cong(?![a-zA-Z])/g, '≅')
    .replace(/\\circ(?![a-zA-Z])/g, '°')
    .replace(/\\%/g, '%')
    .replace(/\\\$/g, '$')
    .replace(/\\pi(?![a-zA-Z])/g, 'π')
    .replace(/\\theta(?![a-zA-Z])/g, 'θ')
    .replace(/\\alpha(?![a-zA-Z])/g, 'α')
    .replace(/\\beta(?![a-zA-Z])/g, 'β')
    .replace(/\\gamma(?![a-zA-Z])/g, 'γ')
    .replace(/\\delta(?![a-zA-Z])/g, 'δ')
    .replace(/\\Delta(?![a-zA-Z])/g, 'Δ')
    .replace(/\\sigma(?![a-zA-Z])/g, 'σ')
    .replace(/\\phi(?![a-zA-Z])/g, 'φ')
    .replace(/\\omega(?![a-zA-Z])/g, 'ω')
    .replace(/\\(sin|cos|tan|cot|sec|cosec|csc|log|ln)(?![a-zA-Z])/g, '$1')
    // Plain-text sqrt / math words
    .replace(/(\d)\s*sqrt\s*(\d+)/gi, '$1√$2')
    .replace(/\bsqrt\s*\(/gi, '√(')
    .replace(/\bsqrt\s*(\d+|[a-zA-Z])\b/gi, '√$1')
    .replace(/\)over\(/gi, ') / (')
    .replace(/([a-zA-Z0-9°θπ)\]])\s+ne\s+([a-zA-Z0-9(\-[])/g, '$1 ≠ $2')
    .replace(/(?<![a-zA-Z])(theta|alpha|beta|gamma)(?![a-zA-Z])/gi, (m) => {
      const lower = m.toLowerCase();
      if (lower === 'theta') return 'θ';
      if (lower === 'alpha') return 'α';
      if (lower === 'beta') return 'β';
      if (lower === 'gamma') return 'γ';
      return m;
    })
    .replace(/(?<![a-zA-Z])(infty|therefore|because|approx|propto)(?![a-zA-Z])/g, (m) => {
      if (m === 'infty') return '∞';
      if (m === 'therefore') return '∴';
      if (m === 'because') return '∵';
      if (m === 'approx') return '≈';
      if (m === 'propto') return '∝';
      return m;
    })
    .replace(/(?<![a-zA-Z])pi(?![a-zA-Z])/g, 'π')
    // Clean stray spaces inside negative superscripts like x⁻ ² -> x⁻²
    .replace(/⁻\s+([⁰¹²³⁴⁵⁶⁷⁸⁹])/g, '⁻$1')
    .replace(/(\d)\s*\^\s*\{\s*([^}]+)\s*\}/g, '$1^{$2}')
    .trim();
}

/**
 * Normalizes math equations and entities into clean readable plain text
 * (useful for Excel exports, search snippets, and previews).
 */
export function cleanMathArtifacts(input: string): string {
  let out = normalizeEntitiesAndSymbols(input);

  // Iteratively flatten nested \frac{a}{b}, \sqrt[n]{a}, and \sqrt{a} for plain-text output
  for (let pass = 0; pass < 4; pass++) {
    const next = out
      .replace(/\\(?:d|t)?frac\{([^{}]+)\}\{([^{}]+)\}/g, (_m, n: string, d: string) => {
        const simpleN = /^[a-zA-Z0-9.√πθ]+$/.test(n.trim());
        const simpleD = /^[a-zA-Z0-9.√πθ]+$/.test(d.trim());
        return `${simpleN ? n.trim() : `(${n.trim()})`}/${simpleD ? d.trim() : `(${d.trim()})`}`;
      })
      .replace(/\\sqrt\[([^\]]+)\]\{([^{}]+)\}/g, (_m, root: string, inner: string) => {
        const cleanRoot = toUnicodeSuper(root.trim()) ?? root.trim();
        const cleanInner = inner.trim();
        return /^[a-zA-Z0-9]+$/.test(cleanInner)
          ? `${cleanRoot}√${cleanInner}`
          : `${cleanRoot}√(${cleanInner})`;
      })
      .replace(/(?:\\)?\bsqrt\{([^{}]+)\}/gi, (_m, inner: string) => {
        const cleanInner = inner.trim();
        return /^[a-zA-Z0-9]+$/.test(cleanInner) ? `√${cleanInner}` : `√(${cleanInner})`;
      });
    if (next === out) break;
    out = next;
  }

  // Convert ^{...} / ^x and _{...} / _x to Unicode super/subscripts where representable
  out = out
    .replace(/\^\{([^{}]+)\}/g, (_m, exp: string) => toUnicodeSuper(exp.trim()) ?? `^(${exp.trim()})`)
    .replace(/\^([0-9n])/g, (_m, exp: string) => toUnicodeSuper(exp) ?? `^${exp}`)
    .replace(/_\{([^{}]+)\}/g, (_m, sub: string) => toUnicodeSub(sub.trim()) ?? `_${sub.trim()}`)
    .replace(/_([0-9])/g, (_m, sub: string) => toUnicodeSub(sub) ?? `_${sub}`);

  return out;
}
