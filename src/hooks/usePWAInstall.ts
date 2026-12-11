import { useCallback, useEffect, useState } from 'react';
import {
  detectEmbeddedIframe,
  getStandaloneAppUrl,
  resolveInstallGuidanceMode,
} from '../utils/pwaHelpers';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroidOrTablet, setIsAndroidOrTablet] = useState(false);
  const [isInIframe, setIsInIframe] = useState(false);
  const [standaloneUrl, setStandaloneUrl] = useState('/');

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    const iosDevice =
      /iphone|ipad|ipod/.test(ua) ||
      (ua.includes('macintosh') &&
        typeof navigator.maxTouchPoints === 'number' &&
        navigator.maxTouchPoints > 1);
    setIsIOS(iosDevice);
    setIsAndroidOrTablet(/android|tablet|ipad|playbook|silk/.test(ua));
    setIsInIframe(detectEmbeddedIframe(window));
    setStandaloneUrl(getStandaloneAppUrl(window.location.href));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  }, [deferredPrompt]);

  const isInstallable = !!deferredPrompt;
  const guidanceMode = resolveInstallGuidanceMode({
    isInstalled,
    isInstallable,
    isInIframe,
    isIOS,
  });

  return {
    isInstallable,
    isInstalled,
    isIOS,
    isAndroidOrTablet,
    isInIframe,
    standaloneUrl,
    guidanceMode,
    install,
  };
}
