import type { AppError } from '../types/domain';

export function normalizeAppError(error: unknown): AppError {
  if (!error) {
    return {
      code: 'UNKNOWN_ERROR',
      message: 'Une erreur inattendue est survenue. Veuillez réessayer.',
      recoverable: true,
    };
  }

  const rawMessage =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : typeof (error as { message?: unknown }).message === 'string'
          ? String((error as { message: string }).message)
          : 'Erreur système';

  const lower = rawMessage.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return {
      code: 'AUTH_INVALID_CREDENTIALS',
      message: 'Adresse e-mail ou mot de passe incorrect.',
      recoverable: true,
    };
  }

  if (lower.includes('email not confirmed')) {
    return {
      code: 'AUTH_EMAIL_UNCONFIRMED',
      message: 'Veuillez confirmer votre adresse e-mail via le lien envoyé dans votre boîte de réception.',
      recoverable: true,
    };
  }

  if (lower.includes('user already registered')) {
    return {
      code: 'AUTH_EMAIL_EXISTS',
      message: 'Un compte existe déjà avec cette adresse e-mail.',
      recoverable: true,
    };
  }

  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network')) {
    return {
      code: 'NETWORK_UNAVAILABLE',
      message: 'Connexion Internet indisponible ou instable. Vérifiez votre réseau puis réessayez.',
      recoverable: true,
    };
  }

  if (lower.includes('mfa') || lower.includes('totp') || lower.includes('aal2')) {
    return {
      code: 'MFA_REQUIRED',
      message: 'Code de double authentification TOTP invalide ou requis.',
      recoverable: true,
    };
  }

  if (lower.includes('row-level security') || lower.includes('permission denied') || lower.includes('accès refusé')) {
    return {
      code: 'FORBIDDEN',
      message: 'Action non autorisée pour votre rôle ou votre établissement.',
      recoverable: false,
    };
  }

  return {
    code: 'APP_ERROR',
    message: rawMessage.length > 180 ? 'Opération impossible. Veuillez vérifier vos informations.' : rawMessage,
    recoverable: true,
  };
}
