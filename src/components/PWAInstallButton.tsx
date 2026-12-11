import { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  HardDriveDownload,
  Loader2,
  Smartphone,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { copyLinkToClipboard } from '../utils/shareLink';

interface PWAInstallButtonProps {
  offlineReadyCount?: number;
  syncingOffline?: boolean;
  onSyncOfflinePack?: () => Promise<void>;
  fullWidth?: boolean;
  onOpenModal?: () => void;
}

export function PWAInstallButton({
  offlineReadyCount = 0,
  syncingOffline = false,
  onSyncOfflinePack,
  fullWidth = false,
  onOpenModal,
}: PWAInstallButtonProps) {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroidOrTablet,
    isInIframe,
    standaloneUrl,
    install,
  } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const handlePrimaryClick = async () => {
    onOpenModal?.();
    if (isInstallable && !isInIframe) {
      const accepted = await install();
      if (!accepted) {
        setShowGuide(true);
      }
      return;
    }
    setShowGuide(true);
  };

  const handleCopyStandaloneUrl = async () => {
    const ok = await copyLinkToClipboard(standaloneUrl);
    if (ok) {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2500);
    }
  };

  if (isInstalled && !onSyncOfflinePack) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handlePrimaryClick()}
        aria-label={isInstalled ? 'Offline Study Pack' : 'Install SSC Math App'}
        title={isInstalled ? 'Offline Study Pack' : 'Install SSC Math App on Android, Tablet or Desktop'}
        className={`clay-btn-soft min-h-[36px] sm:min-h-[38px] px-2 sm:px-3 py-1.5 text-xs font-bold flex items-center gap-1 sm:gap-1.5 whitespace-nowrap shrink-0 ${
          fullWidth ? 'w-full justify-center min-h-[44px]' : ''
        }`}
      >
        {isInstalled ? (
          <HardDriveDownload className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
        ) : (
          <Download className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
        )}
        {fullWidth ? (
          <span className="inline">
            {isInstalled ? 'Offline Study Pack' : isInstallable && !isInIframe ? 'Install App' : 'Install SSC Math App'}
          </span>
        ) : (
          <>
            <span className="sm:hidden">
              {isInstalled ? 'Offline' : 'Install'}
            </span>
            <span className="hidden sm:inline xl:hidden 2xl:inline">
              {isInstalled ? 'Offline Pack' : isInstallable && !isInIframe ? 'Install App' : 'Get App'}
            </span>
          </>
        )}
      </button>

      {showGuide &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-3 sm:p-4 animate-fade-in overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-title"
          >
            <div className="clay-card w-full max-w-md my-auto max-h-[85vh] overflow-y-auto p-5 sm:p-6 space-y-4 animate-panel-reveal">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl clay-inset flex items-center justify-center text-[var(--accent-indigo)] shrink-0">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="pwa-install-title" className="text-base font-extrabold text-[var(--text-primary)]">
                    Install SSC Math Android App
                  </h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Standalone App · Full Screen &amp; Offline Ready
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="clay-btn-soft p-2 rounded-xl"
                aria-label="Close install guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!isInstalled && (
              <div className="clay-inset p-4 space-y-3 text-xs text-[var(--text-primary)] leading-relaxed">
                {isInIframe ? (
                  <>
                    <div className="space-y-1.5">
                      <p className="font-bold text-[var(--deep-rose)]">
                        Why Home Screen Added an AI Studio Shortcut
                      </p>
                      <p className="text-[var(--text-muted)]">
                        You are viewing the app inside an embedded preview frame. Chrome&apos;s menu inside this frame adds an <strong>AI Studio</strong> shortcut instead of installing the real <strong>SSC Math</strong> app. Open the direct app tab below first:
                      </p>
                    </div>

                    <div className="flex flex-col gap-2">
                      <a
                        href={standaloneUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="clay-btn-primary w-full min-h-[42px] px-4 py-2 text-xs font-bold flex items-center justify-center gap-2 no-underline"
                      >
                        <ExternalLink className="w-4 h-4" />
                        <span>Open Standalone App in Chrome</span>
                      </a>

                      <button
                        type="button"
                        onClick={() => void handleCopyStandaloneUrl()}
                        className="clay-btn-soft w-full min-h-[38px] px-3 py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5"
                      >
                        {copiedUrl ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[var(--accent-teal)]" />
                            <span>Direct App Link Copied — Open in Chrome</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
                            <span>Copy Direct App Link</span>
                          </>
                        )}
                      </button>
                    </div>

                    <ol className="list-decimal list-inside space-y-1 text-[11px] text-[var(--text-muted)] pt-1">
                      <li>Tap <strong>Open Standalone App in Chrome</strong> above (or paste the copied link in Chrome).</li>
                      <li>
                        In that direct tab, tap <strong>Install App</strong> or Chrome menu (<strong>⋮</strong>) → <strong>Install app</strong>.
                      </li>
                      <li>
                        <strong>SSC Math</strong> installs to your Android app drawer as a full standalone app.
                      </li>
                    </ol>
                  </>
                ) : isInstallable ? (
                  <div className="space-y-2">
                    <p className="font-semibold">
                      Your device supports instant 1-tap app installation with full-screen mode and offline access.
                    </p>
                    <button
                      type="button"
                      onClick={() => void install()}
                      className="clay-btn-primary w-full py-2.5 px-4 text-xs font-bold flex items-center justify-center gap-2"
                    >
                      <Download className="w-4 h-4" />
                      <span>Install Now</span>
                    </button>
                  </div>
                ) : isIOS ? (
                  <ol className="list-decimal list-inside space-y-1.5 font-medium">
                    <li>
                      Tap the <strong>Share</strong> icon in Safari toolbar.
                    </li>
                    <li>
                      Scroll down and tap <strong>Add to Home Screen</strong>.
                    </li>
                    <li>
                      Open <strong>SSC Math</strong> from your home screen for full-screen study.
                    </li>
                  </ol>
                ) : (
                  <ol className="list-decimal list-inside space-y-1.5 font-medium">
                    <li>
                      {isAndroidOrTablet
                        ? 'Open browser menu (⋮) in Chrome, Edge, or Samsung Internet.'
                        : 'Click the install icon in your browser address bar or menu (⋮).'}
                    </li>
                    <li>
                      Tap <strong>Install app</strong> (choose <strong>Install</strong> when prompted so it installs as a real app, not just a bookmark).
                    </li>
                    <li>
                      Launch <strong>SSC Math</strong> directly from your Android / Tablet app drawer.
                    </li>
                  </ol>
                )}
              </div>
            )}

            {onSyncOfflinePack && (
              <div className="clay-inset p-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-[var(--text-primary)]">Offline Question &amp; Notes Pack</span>
                  <span className="font-mono font-bold text-[var(--accent-teal)] tabular-nums">
                    {offlineReadyCount.toLocaleString()} PYQs Cached
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Download PYQs, Formulas, Rules &amp; Short Tricks to your device so Rapid 10, Practice, Mock Tests, Concepts, and Excel export work even without internet.
                </p>
                <button
                  type="button"
                  disabled={syncingOffline}
                  onClick={() => void onSyncOfflinePack()}
                  className="clay-btn-soft w-full min-h-[42px] px-4 py-2 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {syncingOffline ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-indigo)]" />
                      <span>Downloading Offline Pack...</span>
                    </>
                  ) : offlineReadyCount > 0 ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-[var(--accent-teal)]" />
                      <span>Update Offline Pack</span>
                    </>
                  ) : (
                    <>
                      <HardDriveDownload className="w-4 h-4 text-[var(--accent-indigo)]" />
                      <span>Download Offline Study Pack</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>,
          document.body,
        )}
    </>
  );
}
