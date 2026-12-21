import { TestBed } from '@angular/core/testing';
import { ThemeService } from './theme.service';

describe('ThemeService', () => {
  let systemIsDark: boolean;
  let systemListeners: Set<() => void>;
  let previousPreference: string | null;

  beforeEach(() => {
    previousPreference = localStorage.getItem('bankstack-theme');
    localStorage.removeItem('bankstack-theme');
    systemIsDark = false;
    systemListeners = new Set();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        get matches() {
          return systemIsDark;
        },
        addEventListener: (_: string, listener: () => void) => systemListeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => systemListeners.delete(listener),
      })),
    );
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (previousPreference === null) localStorage.removeItem('bankstack-theme');
    else localStorage.setItem('bankstack-theme', previousPreference);
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.removeProperty('color-scheme');
  });

  function changeSystemTheme(dark: boolean): void {
    systemIsDark = dark;
    systemListeners.forEach((listener) => listener());
  }

  it('defaults to dark even on a light device and keeps that default as the device changes', () => {
    const theme = TestBed.inject(ThemeService);

    expect(theme.preference()).toBe('dark');
    expect(theme.resolvedTheme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    changeSystemTheme(true);
    changeSystemTheme(false);
    expect(theme.resolvedTheme()).toBe('dark');
  });

  it('follows a saved system preference, including subsequent changes', () => {
    localStorage.setItem('bankstack-theme', 'system');
    systemIsDark = true;
    const theme = TestBed.inject(ThemeService);

    expect(theme.preference()).toBe('system');
    expect(theme.resolvedTheme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    changeSystemTheme(false);
    expect(theme.resolvedTheme()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it.each(['light', 'dark'] as const)(
    'restores saved %s even when the system differs',
    (preference) => {
      localStorage.setItem('bankstack-theme', preference);
      systemIsDark = preference === 'light';
      const theme = TestBed.inject(ThemeService);

      expect(theme.preference()).toBe(preference);
      expect(theme.resolvedTheme()).toBe(preference);
      changeSystemTheme(true);
      changeSystemTheme(false);
      expect(theme.resolvedTheme()).toBe(preference);
    },
  );

  it('persists explicit choices and resumes following the system when requested', () => {
    const theme = TestBed.inject(ThemeService);
    theme.setPreference('dark');
    expect(localStorage.getItem('bankstack-theme')).toBe('dark');
    expect(theme.resolvedTheme()).toBe('dark');

    theme.setPreference('light');
    changeSystemTheme(true);
    expect(localStorage.getItem('bankstack-theme')).toBe('light');
    expect(theme.resolvedTheme()).toBe('light');

    theme.setPreference('system');
    expect(localStorage.getItem('bankstack-theme')).toBe('system');
    expect(theme.resolvedTheme()).toBe('dark');
  });

  it('falls back to dark for an unrecognized saved choice', () => {
    localStorage.setItem('bankstack-theme', 'invalid-theme');
    const theme = TestBed.inject(ThemeService);

    expect(theme.preference()).toBe('dark');
    expect(theme.resolvedTheme()).toBe('dark');
  });

  it('continues to work when browser storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    const theme = TestBed.inject(ThemeService);

    expect(theme.preference()).toBe('dark');
    expect(theme.resolvedTheme()).toBe('dark');
    expect(() => theme.setPreference('light')).not.toThrow();
    expect(theme.resolvedTheme()).toBe('light');
  });

  it('reflects a preference changed or cleared in another tab', () => {
    const theme = TestBed.inject(ThemeService);
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'bankstack-theme', newValue: 'light' }),
    );
    expect(theme.preference()).toBe('light');
    expect(theme.resolvedTheme()).toBe('light');

    window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null }));
    expect(theme.preference()).toBe('dark');
    expect(theme.resolvedTheme()).toBe('dark');
  });
});
