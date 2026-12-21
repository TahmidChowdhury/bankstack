import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';

export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

// Keep this key and the preference rules aligned with the early script in index.html.
const STORAGE_KEY = 'bankstack-theme';

function parsePreference(value: string | null): ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'dark';
}

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly window = this.document.defaultView;
  private readonly systemTheme = this.window?.matchMedia?.('(prefers-color-scheme: dark)');
  private readonly selectedPreference = signal<ThemePreference>(this.readPreference());
  private readonly activeTheme = signal<Theme>('dark');

  readonly preference = this.selectedPreference.asReadonly();
  readonly resolvedTheme = this.activeTheme.asReadonly();

  constructor() {
    this.applyTheme();

    const onSystemChange = () => {
      if (this.preference() === 'system') this.applyTheme();
    };
    const onStorageChange = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      this.selectedPreference.set(parsePreference(event.newValue));
      this.applyTheme();
    };

    this.systemTheme?.addEventListener('change', onSystemChange);
    this.window?.addEventListener('storage', onStorageChange);
    inject(DestroyRef).onDestroy(() => {
      this.systemTheme?.removeEventListener('change', onSystemChange);
      this.window?.removeEventListener('storage', onStorageChange);
    });
  }

  setPreference(preference: ThemePreference): void {
    this.selectedPreference.set(preference);
    this.applyTheme();
    try {
      this.window?.localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      // A blocked or full storage area must not prevent changing the current theme.
    }
  }

  private readPreference(): ThemePreference {
    try {
      return parsePreference(this.window?.localStorage.getItem(STORAGE_KEY) ?? null);
    } catch {
      return 'dark';
    }
  }

  private applyTheme(): void {
    const preference = this.preference();
    const theme =
      preference === 'system' ? (this.systemTheme?.matches ? 'dark' : 'light') : preference;
    this.activeTheme.set(theme);
    this.document.documentElement.setAttribute('data-theme', theme);
    this.document.documentElement.style.colorScheme = theme;
  }
}
