import { Fragment, useState, type ReactNode } from 'react';
import { cleanMathArtifacts, normalizeEntitiesAndSymbols } from '../utils/mathText';

export { cleanMathArtifacts };

interface ClayToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  ariaLabel?: string;
}

export function ClayToggle({ checked, onChange, label, ariaLabel }: ClayToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? label ?? 'Toggle'}
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2.5 cursor-pointer select-none group"
    >
      <span
        className={`relative inline-flex items-center w-12 h-7 rounded-full p-1 transition-all duration-300 ${
          checked
            ? 'bg-gradient-to-b from-[#FFB3C6] to-[#F187A4] shadow-[inset_2px_2px_6px_rgba(164,50,86,0.32),inset_-2px_-2px_5px_rgba(255,255,255,0.65),4px_4px_10px_var(--shadow-dark)]'
            : 'bg-[var(--surface-clay-deep)] shadow-[inset_4px_4px_8px_var(--shadow-dark),inset_-3px_-3px_7px_var(--shadow-light)]'
        }`}
      >
        <span
          className={`w-5 h-5 rounded-full transition-transform duration-300 ${
            checked ? 'translate-x-5' : 'translate-x-0'
          } bg-gradient-to-br from-white to-[#FFE5EC] shadow-[2px_3px_6px_rgba(145,58,82,0.32),inset_0_1.5px_2px_#ffffff]`}
        />
      </span>
      {label && <span className="text-xs font-semibold text-[var(--text-primary)]">{label}</span>}
    </button>
  );
}

function readBalancedGroup(src: string, startIdx: number): { content: string; nextIdx: number } | null {
  if (startIdx >= src.length || src[startIdx] !== '{') return null;
  let depth = 0;
  let i = startIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return {
          content: src.slice(startIdx + 1, i),
          nextIdx: i + 1,
        };
      }
    }
    i++;
  }
  return null;
}

function skipSpaces(src: string, idx: number): number {
  let i = idx;
  while (i < src.length && src[i] === ' ') i++;
  return i;
}

function renderInlineMath(src: string, depth = 0): ReactNode[] {
  if (!src) return [];
  if (depth > 5) return [cleanMathArtifacts(src)];

  const nodes: ReactNode[] = [];
  let buffer = '';
  let i = 0;
  let keyCounter = 0;

  const flushBuffer = () => {
    if (buffer) {
      nodes.push(<Fragment key={`t-${depth}-${keyCounter++}`}>{buffer}</Fragment>);
      buffer = '';
    }
  };

  while (i < src.length) {
    // 1. \frac{num}{den}, \dfrac{num}{den}, \tfrac{num}{den}
    if (
      src.startsWith('\\frac', i) ||
      src.startsWith('\\dfrac', i) ||
      src.startsWith('\\tfrac', i)
    ) {
      const cmdLen = src.startsWith('\\frac', i) ? 5 : 6;
      const numStart = skipSpaces(src, i + cmdLen);
      const numGroup = readBalancedGroup(src, numStart);
      if (numGroup) {
        const denStart = skipSpaces(src, numGroup.nextIdx);
        const denGroup = readBalancedGroup(src, denStart);
        if (denGroup) {
          flushBuffer();
          const numText = numGroup.content.trim();
          const denText = denGroup.content.trim();
          const useStacked = numText.length <= 28 && denText.length <= 28 && !numText.includes('\n');
          if (useStacked) {
            nodes.push(
              <span
                key={`f-${depth}-${keyCounter++}`}
                className="inline-flex flex-col items-center justify-center align-middle mx-1 leading-[1.15] text-[0.9em]"
              >
                <span className="px-1 border-b border-current text-center">
                  {renderInlineMath(numText, depth + 1)}
                </span>
                <span className="px-1 pt-[1px] text-center">
                  {renderInlineMath(denText, depth + 1)}
                </span>
              </span>,
            );
          } else {
            nodes.push(
              <span key={`f-${depth}-${keyCounter++}`} className="inline">
                ({renderInlineMath(numText, depth + 1)}) / ({renderInlineMath(denText, depth + 1)})
              </span>,
            );
          }
          i = denGroup.nextIdx;
          continue;
        }
      }
      buffer += '/';
      i += cmdLen;
      continue;
    }

    // 2. \sqrt[n]{inner} or \sqrt{inner}
    if (src.startsWith('\\sqrt', i)) {
      let cursor = skipSpaces(src, i + 5);
      let rootDegree: string | null = null;
      if (src[cursor] === '[') {
        const closeBracket = src.indexOf(']', cursor + 1);
        if (closeBracket > cursor && closeBracket - cursor <= 8) {
          rootDegree = src.slice(cursor + 1, closeBracket).trim();
          cursor = skipSpaces(src, closeBracket + 1);
        }
      }
      const group = readBalancedGroup(src, cursor);
      if (group) {
        flushBuffer();
        nodes.push(
          <span
            key={`sq-${depth}-${keyCounter++}`}
            className="inline-flex items-baseline mx-0.5 whitespace-nowrap"
          >
            {rootDegree && (
              <sup className="text-[0.68em] font-bold leading-none -mr-0.5">{rootDegree}</sup>
            )}
            <span aria-hidden="true" className="font-sans select-none">
              √
            </span>
            <span className="border-t border-current px-0.5 leading-snug">
              {renderInlineMath(group.content.trim(), depth + 1)}
            </span>
          </span>,
        );
        i = group.nextIdx;
        continue;
      }
      buffer += '√';
      i += 5;
      continue;
    }

    // 3. Exponents: ^{expr} or ^token
    if (src[i] === '^') {
      const nextPos = skipSpaces(src, i + 1);
      if (src[nextPos] === '{') {
        const grp = readBalancedGroup(src, nextPos);
        if (grp) {
          flushBuffer();
          nodes.push(
            <sup key={`sup-${depth}-${keyCounter++}`} className="text-[0.74em] leading-none font-semibold">
              {renderInlineMath(grp.content.trim(), depth + 1)}
            </sup>,
          );
          i = grp.nextIdx;
          continue;
        }
      } else {
        const tokMatch = src.slice(nextPos).match(/^(-?\d+(?:\.\d+)?|[a-zA-Z])/);
        if (tokMatch) {
          flushBuffer();
          nodes.push(
            <sup key={`sup-${depth}-${keyCounter++}`} className="text-[0.74em] leading-none font-semibold">
              {tokMatch[1]}
            </sup>,
          );
          i = nextPos + tokMatch[0].length;
          continue;
        }
      }
    }

    // 4. Subscripts: _{expr} or _token (only when attached to variable/Greek symbol/closing paren/numeric index)
    if (src[i] === '_' && i > 0 && /[a-zA-Z0-9)\]θαβγδΔσφωπ]/.test(src[i - 1])) {
      const nextPos = i + 1;
      if (src[nextPos] === '{') {
        const grp = readBalancedGroup(src, nextPos);
        if (grp) {
          flushBuffer();
          nodes.push(
            <sub key={`sub-${depth}-${keyCounter++}`} className="text-[0.74em] leading-none font-semibold">
              {renderInlineMath(grp.content.trim(), depth + 1)}
            </sub>,
          );
          i = grp.nextIdx;
          continue;
        }
      } else {
        const tokMatch = src.slice(nextPos).match(/^([0-9a-zA-Z]{1,3})\b/);
        if (tokMatch) {
          flushBuffer();
          nodes.push(
            <sub key={`sub-${depth}-${keyCounter++}`} className="text-[0.74em] leading-none font-semibold">
              {tokMatch[1]}
            </sub>,
          );
          i = nextPos + tokMatch[0].length;
          continue;
        }
      }
    }

    buffer += src[i];
    i++;
  }

  flushBuffer();
  return nodes;
}

interface RichMathContentProps {
  text: string | null | undefined;
  className?: string;
}

export function RichMathContent({ text, className = '' }: RichMathContentProps) {
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});
  if (!text) return null;

  const normalized = normalizeEntitiesAndSymbols(text);
  const parts = normalized.split(/(\[IMAGE:\s*https?:\/\/[^\]]+\])/gi);

  return (
    <div className={`space-y-3 whitespace-pre-wrap break-words ${className}`}>
      {parts.map((part, idx) => {
        const match = part.match(/^\[IMAGE:\s*(https?:\/\/[^\]]+)\]$/i);
        if (match) {
          const url = match[1].trim();
          if (brokenUrls[url]) {
            return (
              <div
                key={idx}
                className="clay-inset px-4 py-2.5 text-xs text-[var(--text-muted)] inline-block"
              >
                Diagram could not be loaded
              </div>
            );
          }
          return (
            <div
              key={idx}
              className="my-2 p-3 rounded-2xl bg-white/95 border border-white/80 shadow-[6px_6px_16px_var(--shadow-dark)] inline-block max-w-full"
            >
              <img
                src={url}
                alt="Mathematical diagram"
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setBrokenUrls((prev) => ({ ...prev, [url]: true }))}
                className="max-h-64 w-auto object-contain rounded-xl mx-auto"
              />
            </div>
          );
        }
        if (!part.trim()) return null;
        return <span key={idx}>{renderInlineMath(part)}</span>;
      })}
    </div>
  );
}
