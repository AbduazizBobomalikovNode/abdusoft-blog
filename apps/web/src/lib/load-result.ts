/**
 * Ro'yxat sahifalarida "yuklab bo'lmadi" va "haqiqatan bo'sh"ni farqlash:
 * fetch yordamchilari xatoda `null` qaytaradi, bo'sh ro'yxat esa `[]`.
 */
export function isLoadFailure<T>(value: T | null | undefined): value is null | undefined {
  return value === null || value === undefined;
}

export interface SettingsLoadFailures {
  site: boolean;
  integrations: boolean;
  distribution: boolean;
}

/** Sozlamalar sahifasi: qaysi qismlar yuklanmagan — shu qismlarda saqlash o'chiriladi. */
export function settingsLoadFailures(input: {
  site: unknown;
  integrations: unknown;
  distribution: unknown;
  distributionEnabled: boolean;
}): SettingsLoadFailures {
  return {
    site: isLoadFailure(input.site),
    integrations: isLoadFailure(input.integrations),
    distribution: input.distributionEnabled && isLoadFailure(input.distribution),
  };
}

export function hasSettingsFailure(f: SettingsLoadFailures): boolean {
  return f.site || f.integrations || f.distribution;
}
