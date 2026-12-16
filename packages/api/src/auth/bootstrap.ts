import { SystemRoles } from 'librechat-data-provider';
import type { RegistrationBootstrap } from 'librechat-data-provider';

type Lock = <T>(
  operation: (fence: () => Promise<void>) => Promise<T>,
  limits?: RegistrationBootstrap,
) => Promise<T>;

/**
 * Synapse never promotes the first account to ADMIN: platform superadmins come only from
 * `PLATFORM_SUPERADMIN_EMAILS` (security hardening, 5057ac4206). An account gets the role its
 * trusted caller set, else USER. The bootstrap inputs stay in the signature so the local
 * registration and LDAP callers keep upstream's shape.
 */
export async function withBootstrapRole<T>(
  {
    role,
  }: {
    role?: string;
    empty: boolean;
    count: () => Promise<number>;
    lock: Lock;
    limits?: RegistrationBootstrap;
  },
  provision: (role: string, fence?: () => Promise<void>) => Promise<T>,
): Promise<T> {
  return provision(role ?? SystemRoles.USER);
}
