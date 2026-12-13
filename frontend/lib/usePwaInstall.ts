'use client';

import { useState, useEffect, useCallback } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Shared module-level state so `beforeinstallprompt` is never missed during hydration
// or lost between PwaRegister and Settings, and never reused after consumption.
let sharedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let sharedIsInstalled = false;
let listenersAttached = false;
const subscribers = new Set<() => void>();

function notifySubscribers() {
  subscribers.forEach((cb) => cb());
}

function ensureGlobalListeners() {
  if (typeof window === 'undefined' || listenersAttached) return;
  listenersAttached = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    sharedDeferredPrompt = e as BeforeInstallPromptEvent;
    notifySubscribers();
  });

  window.addEventListener('appinstalled', () => {
    sharedIsInstalled = true;
    sharedDeferredPrompt = null;
    notifySubscribers();
  });
}

ensureGlobalListeners();

export function usePwaInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => sharedDeferredPrompt
  );
  const [isInstalled, setIsInstalled] = useState(() => sharedIsInstalled);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [isPrompting, setIsPrompting] = useState(false);
  const [swUpdateAvailable] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    ensureGlobalListeners();

    const syncSharedState = () => {
      setDeferredPrompt(sharedDeferredPrompt);
      if (sharedIsInstalled) {
        setIsInstalled(true);
      }
    };

    subscribers.add(syncSharedState);
    syncSharedState();

    setIsOnline(navigator.onLine);
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const checkStandalone = () => {
      const isStandaloneMode =
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as unknown as { standalone?: boolean }).standalone === true ||
        document.referrer.includes('android-app://');
      setIsStandalone(isStandaloneMode);
      if (isStandaloneMode) {
        sharedIsInstalled = true;
        setIsInstalled(true);
      }
    };

    checkStandalone();

    const userAgent = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(userAgent));

    setDismissed(localStorage.getItem('daybyday_pwa_dismissed') === 'true');

    return () => {
      subscribers.delete(syncSharedState);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    const promptEvent = sharedDeferredPrompt || deferredPrompt;
    if (!promptEvent || isPrompting) {
      return false;
    }

    setIsPrompting(true);
    // Clear immediately so a single-use BeforeInstallPromptEvent can never be prompted twice
    sharedDeferredPrompt = null;
    notifySubscribers();

    try {
      await promptEvent.prompt();
      const choiceResult = await promptEvent.userChoice;
      if (choiceResult.outcome === 'accepted') {
        sharedIsInstalled = true;
        setIsInstalled(true);
        notifySubscribers();
        return true;
      }
    } catch (err) {
      console.warn('PWA install prompt error:', err);
    } finally {
      setIsPrompting(false);
    }
    return false;
  }, [deferredPrompt, isPrompting]);

  const dismissBanner = useCallback(() => {
    setDismissed(true);
    localStorage.setItem('daybyday_pwa_dismissed', 'true');
  }, []);

  const resetDismissal = useCallback(() => {
    setDismissed(false);
    localStorage.removeItem('daybyday_pwa_dismissed');
  }, []);

  const canPrompt = !!deferredPrompt;

  return {
    isInstallable: canPrompt && !dismissed && !isStandalone && !isInstalled,
    canPrompt,
    isInstalled,
    isStandalone,
    isIOS,
    isOnline,
    isPrompting,
    swUpdateAvailable,
    dismissed,
    promptInstall,
    dismissBanner,
    resetDismissal,
  };
}
