import { createAuthClient } from 'better-auth/client';
import { emailOTPClient } from 'better-auth/client/plugins';

export function createTarmacAuthClient(baseUrl: string) {
  const effectiveBase = baseUrl ? baseUrl.replace(/\/+$/, '') : window.location.origin;
  return createAuthClient({
    baseURL: effectiveBase,
    fetchOptions: {
      credentials: 'include',
    },
    plugins: [emailOTPClient()],
  });
}
