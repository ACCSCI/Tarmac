import type { SecretAccessMode, TokenAction, TokenScope } from './types.ts';

const SECRET_MODE_RANK: Record<SecretAccessMode, number> = {
  none: 0,
  inject_only: 1,
  read: 2,
  write: 3,
};

export function canPerformAction(scope: TokenScope, action: TokenAction): boolean {
  if (scope.isFullAdmin || scope.actions.includes('admin')) {
    return true;
  }
  return scope.actions.includes(action);
}

export function canAccessDevice(
  scope: TokenScope,
  deviceId: string,
  deviceTags: string[] = [],
): boolean {
  if (scope.isFullAdmin || scope.devices.includes('*')) {
    return true;
  }
  if (scope.devices.includes(deviceId)) {
    return true;
  }
  return deviceTags.some((tag) => scope.devices.includes(`tag:${tag}`));
}

export function canAccessSecret(
  scope: TokenScope,
  secretScope: string,
  requiredMode: SecretAccessMode,
): boolean {
  if (scope.isFullAdmin) {
    return true;
  }
  if (SECRET_MODE_RANK[scope.secretMode] < SECRET_MODE_RANK[requiredMode]) {
    return false;
  }
  if (scope.secretScopes.length === 0 || scope.secretScopes.includes('*')) {
    return true;
  }
  return scope.secretScopes.some((allowed) => {
    if (allowed.endsWith('*')) {
      return secretScope.startsWith(allowed.slice(0, -1));
    }
    return secretScope === allowed || secretScope.startsWith(`${allowed}/`);
  });
}
