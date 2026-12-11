export type InstallGuidanceMode = 'installed' | 'iframe' | 'native' | 'ios' | 'browser-guide';

export function detectEmbeddedIframe(
  win: { self?: unknown; top?: unknown } | undefined = typeof window !== 'undefined' ? window : undefined,
): boolean {
  if (!win) return false;
  try {
    return win.self !== win.top;
  } catch {
    return true;
  }
}

export function getStandaloneAppUrl(
  locationHref: string = typeof window !== 'undefined' ? window.location.href : '',
): string {
  if (!locationHref) return '/';
  try {
    const parsed = new URL(locationHref);
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return locationHref;
  }
}

export function resolveInstallGuidanceMode(params: {
  isInstalled: boolean;
  isInstallable: boolean;
  isInIframe: boolean;
  isIOS: boolean;
}): InstallGuidanceMode {
  if (params.isInstalled) return 'installed';
  if (params.isInIframe) return 'iframe';
  if (params.isInstallable) return 'native';
  if (params.isIOS) return 'ios';
  return 'browser-guide';
}
