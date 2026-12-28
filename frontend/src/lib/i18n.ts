import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import enTranslation from '../locales/en.json';

// English ships with the first load; Malayalam and German download on demand when selected or detected.
const LAZY_LOCALES: Record<string, () => Promise<{ default: Record<string, unknown> }>> = {
  ml: () => import('../locales/ml.json'),
  de: () => import('../locales/de.json'),
};

const loadLocale = async (lng: string | undefined) => {
  const code = (lng || '').split('-')[0].toLowerCase();
  const loader = LAZY_LOCALES[code];
  if (!loader || i18n.hasResourceBundle(code, 'translation')) return;
  try {
    const mod = await loader();
    i18n.addResourceBundle(code, 'translation', mod.default, true, true);
  } catch {
    // Keep English fallback on transient network failure
  }
};

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: enTranslation },
    },
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false, // React already safeguards from XSS
    },
    detection: {
      order: ['localStorage', 'navigator'],
      caches: ['localStorage'],
    },
    react: {
      // Re-render mounted components as soon as a lazy locale bundle is added
      bindI18nStore: 'added',
    },
  });

// Wait for a lazily loaded locale before switching, so UI labels swap cleanly without flashing English
const originalChangeLanguage = i18n.changeLanguage.bind(i18n);
i18n.changeLanguage = async (lng, callback) => {
  await loadLocale(lng);
  return originalChangeLanguage(lng, callback);
};

// If the visitor's saved/browser language is Malayalam or German, fetch it right away
if (i18n.language && !i18n.language.toLowerCase().startsWith('en')) {
  loadLocale(i18n.language);
}

export default i18n;
