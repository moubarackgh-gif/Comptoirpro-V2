import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  SUPER_ADMIN_TOTP_FRIENDLY_NAME,
  cleanupUnverifiedSuperAdminTotpFactors,
  enrollSuperAdminTotp,
  normalizeTotpQrCode,
  prepareSuperAdminTotpSetup,
  verifyTotpChallenge,
  type MfaClientLike,
  type MfaFactorLike,
} from '../../services/authService.ts';

interface StoredFactor extends MfaFactorLike {
  userId: string;
  secret: string;
  validCode: string;
}

/**
 * Simulateur fidèle du comportement réel de GoTrueClient (@supabase/auth-js) :
 * - listFactors().data.totp ne contient QUE les facteurs status === 'verified'
 * - listFactors().data.all contient tous les facteurs de l'utilisateur courant
 * - enroll() échoue si un facteur non supprimé porte déjà le même friendly_name
 * - verify() élève currentLevel de 'aal1' à 'aal2' uniquement si le code à 6 chiffres est correct
 */
function createMockSupabaseMfa(options?: {
  currentUserId?: string;
  initialFactors?: StoredFactor[];
  initialAal?: 'aal1' | 'aal2';
  failOnUnenrollId?: string;
  failOnEnroll?: boolean;
  failAalElevationAfterVerify?: boolean;
}) {
  const activeUserId = options?.currentUserId ?? 'super-admin-1';
  const factors: StoredFactor[] = [...(options?.initialFactors ?? [])];
  let currentLevel: 'aal1' | 'aal2' = options?.initialAal ?? 'aal1';
  let enrollCounter = 0;

  const calls = {
    listFactors: 0,
    unenroll: [] as string[],
    enroll: [] as string[],
    challenge: [] as string[],
    verify: [] as Array<{ factorId: string; code: string }>,
  };

  const client: MfaClientLike = {
    auth: {
      getUser: async () => ({
        data: { user: { id: activeUserId } },
        error: null,
      }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => {
          const hasVerified = factors.some(
            (f) => f.userId === activeUserId && f.status === 'verified'
          );
          return {
            data: {
              currentLevel,
              nextLevel: hasVerified ? 'aal2' : 'aal1',
            },
            error: null,
          };
        },
        listFactors: async () => {
          calls.listFactors += 1;
          const userFactors = factors.filter((f) => f.userId === activeUserId);
          return {
            data: {
              all: userFactors.map((f) => ({ ...f })),
              totp: userFactors
                .filter((f) => f.factor_type === 'totp' && f.status === 'verified')
                .map((f) => ({ ...f })),
            },
            error: null,
          };
        },
        unenroll: async ({ factorId }) => {
          calls.unenroll.push(factorId);
          if (options?.failOnUnenrollId === factorId) {
            return {
              data: null,
              error: { message: 'MFA unenroll refused by server' },
            };
          }
          const idx = factors.findIndex(
            (f) => f.id === factorId && f.userId === activeUserId
          );
          if (idx === -1) {
            return { data: null, error: { message: 'Factor not found' } };
          }
          factors.splice(idx, 1);
          return { data: { id: factorId }, error: null };
        },
        enroll: async ({ friendlyName }) => {
          calls.enroll.push(friendlyName);
          if (options?.failOnEnroll) {
            return { data: null, error: { message: 'MFA enrollment error' } };
          }
          const conflict = factors.find(
            (f) =>
              f.userId === activeUserId &&
              (f.friendly_name ?? f.friendlyName) === friendlyName
          );
          if (conflict) {
            return {
              data: null,
              error: {
                message: `A factor with the friendly name '${friendlyName}' for this user already exists`,
              },
            };
          }
          enrollCounter += 1;
          const newId = `totp-new-${enrollCounter}`;
          const secret = `JBSWY3DPEHPK3PXP${enrollCounter}`;
          const created: StoredFactor = {
            id: newId,
            userId: activeUserId,
            factor_type: 'totp',
            status: 'unverified',
            friendly_name: friendlyName,
            secret,
            validCode: '654321',
          };
          factors.push(created);
          return {
            data: {
              id: newId,
              totp: {
                qr_code: 'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"><path fill="#000"/></svg>',
                secret,
                uri: `otpauth://totp/COMPTOIRPRO?secret=${secret}`,
              },
            },
            error: null,
          };
        },
        challenge: async ({ factorId }) => {
          calls.challenge.push(factorId);
          const found = factors.find(
            (f) => f.id === factorId && f.userId === activeUserId
          );
          if (!found) {
            return { data: null, error: { message: 'Factor not found' } };
          }
          return { data: { id: `challenge-${factorId}` }, error: null };
        },
        verify: async ({ factorId, code }) => {
          calls.verify.push({ factorId, code });
          const found = factors.find(
            (f) => f.id === factorId && f.userId === activeUserId
          );
          if (!found) {
            return { data: null, error: { message: 'Factor not found' } };
          }
          if (code !== found.validCode) {
            return { data: null, error: { message: 'Invalid TOTP code entered' } };
          }
          found.status = 'verified';
          if (!options?.failAalElevationAfterVerify) {
            currentLevel = 'aal2';
          }
          return {
            data: {
              access_token: 'jwt-aal2',
              user: { id: activeUserId },
            },
            error: null,
          };
        },
      },
    },
  };

  return { client, factors, calls, getLevel: () => currentLevel };
}

test('1. Première configuration TOTP : listFactors puis création QR code et clé manuelle', async () => {
  const mock = createMockSupabaseMfa();
  const setup = await prepareSuperAdminTotpSetup('super-admin-1', mock.client);

  assert.equal(setup.status, 'enrolled');
  assert.ok(mock.calls.listFactors >= 1);
  assert.deepEqual(mock.calls.unenroll, []);
  assert.deepEqual(mock.calls.enroll, [SUPER_ADMIN_TOTP_FRIENDLY_NAME]);
  assert.equal(setup.factorId, 'totp-new-1');
  assert.ok(setup.qrCode?.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.equal(setup.qrCode?.includes('#000'), false);
  assert.equal(setup.secret, 'JBSWY3DPEHPK3PXP1');
});

test('2. Actualisation de la page avant validation : nettoie le facteur unverified et ré-enrôle sans erreur', async () => {
  const mock = createMockSupabaseMfa();

  // 1er chargement avant validation
  const first = await prepareSuperAdminTotpSetup('super-admin-1', mock.client);
  assert.equal(first.status, 'enrolled');
  assert.equal(first.factorId, 'totp-new-1');

  // Actualisation de la page (F5) avant saisie du code 6 chiffres
  const afterRefresh = await prepareSuperAdminTotpSetup('super-admin-1', mock.client);
  assert.equal(afterRefresh.status, 'enrolled');
  assert.deepEqual(afterRefresh.removedFactorIds, ['totp-new-1']);
  assert.equal(afterRefresh.factorId, 'totp-new-2');
  assert.equal(mock.factors.length, 1);
});

test('3. Retour sur la page après fermeture de l’application (incomplet puis vérifié)', async () => {
  // Cas A : fermeture avant validation -> reprend proprement en supprimant le facteur incomplet
  const incompleteMock = createMockSupabaseMfa({
    initialFactors: [
      {
        id: 'stale-unverified',
        userId: 'super-admin-1',
        factor_type: 'totp',
        status: 'unverified',
        friendly_name: SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        secret: 'OLD',
        validCode: '111111',
      },
    ],
  });
  const resumed = await prepareSuperAdminTotpSetup('super-admin-1', incompleteMock.client);
  assert.equal(resumed.status, 'enrolled');
  assert.deepEqual(incompleteMock.calls.unenroll, ['stale-unverified']);
  assert.equal(resumed.factorId, 'totp-new-1');

  // Cas B : retour après validation précédente -> demande uniquement le code à 6 chiffres
  const verifiedMock = createMockSupabaseMfa({
    initialFactors: [
      {
        id: 'verified-existing',
        userId: 'super-admin-1',
        factor_type: 'totp',
        status: 'verified',
        friendly_name: SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        secret: 'VERIFIEDSECRET',
        validCode: '654321',
      },
    ],
  });
  const challengeOnly = await prepareSuperAdminTotpSetup('super-admin-1', verifiedMock.client);
  assert.equal(challengeOnly.status, 'challenge_required');
  assert.equal(challengeOnly.factorId, 'verified-existing');
  assert.equal(challengeOnly.qrCode, null);
  assert.deepEqual(verifiedMock.calls.unenroll, []);
  assert.deepEqual(verifiedMock.calls.enroll, []);
});

test('4. Facteur non vérifié déjà présent : ne touche ni aux autres libellés ni aux autres utilisateurs', async () => {
  const mock = createMockSupabaseMfa({
    currentUserId: 'super-admin-1',
    initialFactors: [
      {
        id: 'incomplete-comptoirpro',
        userId: 'super-admin-1',
        factor_type: 'totp',
        status: 'unverified',
        friendly_name: SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        secret: 'STALE',
        validCode: '000000',
      },
      {
        id: 'other-label-unverified',
        userId: 'super-admin-1',
        factor_type: 'totp',
        status: 'unverified',
        friendly_name: 'Autre Appareil Personnel',
        secret: 'OTHER',
        validCode: '222222',
      },
      {
        id: 'other-user-factor',
        userId: 'other-user-99',
        factor_type: 'totp',
        status: 'unverified',
        friendly_name: SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        secret: 'OTHERUSER',
        validCode: '333333',
      },
    ],
  });

  const enrolled = await enrollSuperAdminTotp(
    SUPER_ADMIN_TOTP_FRIENDLY_NAME,
    mock.client,
    'super-admin-1'
  );
  assert.deepEqual(mock.calls.unenroll, ['incomplete-comptoirpro']);
  assert.equal(enrolled.id, 'totp-new-1');
  assert.ok(mock.factors.some((f) => f.id === 'other-label-unverified'));
  assert.ok(mock.factors.some((f) => f.id === 'other-user-factor'));
});

test('5. Facteur déjà vérifié : jamais supprimé et aucun nouvel enrôlement', async () => {
  const mock = createMockSupabaseMfa({
    initialFactors: [
      {
        id: 'verified-1',
        userId: 'super-admin-1',
        factor_type: 'totp',
        status: 'verified',
        friendly_name: SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        secret: 'KEEPME',
        validCode: '654321',
      },
      {
        id: 'stale-2',
        userId: 'super-admin-1',
        factor_type: 'totp',
        status: 'unverified',
        friendly_name: SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        secret: 'DROPME',
        validCode: '123456',
      },
    ],
  });

  const setup = await prepareSuperAdminTotpSetup('super-admin-1', mock.client);
  assert.equal(setup.status, 'challenge_required');
  assert.equal(setup.factorId, 'verified-1');
  assert.deepEqual(mock.calls.unenroll, []);
  assert.deepEqual(mock.calls.enroll, []);

  // Même si un appel direct à cleanupUnverifiedSuperAdminTotpFactors est effectué, le facteur vérifié reste intact
  const cleanup = await cleanupUnverifiedSuperAdminTotpFactors('super-admin-1', mock.client);
  assert.equal(cleanup.verifiedFactor?.id, 'verified-1');
  assert.deepEqual(cleanup.removedFactorIds, ['stale-2']);
  assert.ok(mock.factors.some((f) => f.id === 'verified-1' && f.status === 'verified'));

  // Et enrollSuperAdminTotp refuse explicitement de créer un doublon par-dessus un facteur vérifié
  await assert.rejects(
    () => enrollSuperAdminTotp(SUPER_ADMIN_TOTP_FRIENDLY_NAME, mock.client, 'super-admin-1'),
    /facteur TOTP vérifié est déjà actif/i
  );
});

test('6. Code incorrect : erreur explicite et la session reste en aal1', async () => {
  const mock = createMockSupabaseMfa();
  const setup = await prepareSuperAdminTotpSetup('super-admin-1', mock.client);
  assert.equal(setup.status, 'enrolled');

  await assert.rejects(
    () => verifyTotpChallenge(setup.factorId, '000000', mock.client),
    /incorrect ou expiré/i
  );
  assert.equal(mock.getLevel(), 'aal1');
});

test('7. Code correct : validation confirmée et session élevée au niveau aal2', async () => {
  const mock = createMockSupabaseMfa();
  const setup = await prepareSuperAdminTotpSetup('super-admin-1', mock.client);
  assert.equal(setup.status, 'enrolled');

  const verified = await verifyTotpChallenge(setup.factorId, '654321', mock.client);
  assert.equal(verified.currentLevel, 'aal2');
  assert.equal(mock.getLevel(), 'aal2');
});

test('8. Erreur de nettoyage ou d’enrôlement : échec explicite sans prétendre à la réussite', async () => {
  const failUnenrollMock = createMockSupabaseMfa({
    failOnUnenrollId: 'stale-1',
    initialFactors: [
      {
        id: 'stale-1',
        userId: 'super-admin-1',
        factor_type: 'totp',
        status: 'unverified',
        friendly_name: SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        secret: 'STALE',
        validCode: '111111',
      },
    ],
  });

  await assert.rejects(
    () => prepareSuperAdminTotpSetup('super-admin-1', failUnenrollMock.client),
    /Impossible de nettoyer l’ancienne configuration TOTP incomplète/i
  );
  assert.deepEqual(failUnenrollMock.calls.enroll, []);

  const failVerifyAalMock = createMockSupabaseMfa({ failAalElevationAfterVerify: true });
  const setup = await prepareSuperAdminTotpSetup('super-admin-1', failVerifyAalMock.client);
  assert.equal(setup.status, 'enrolled');
  await assert.rejects(
    () => verifyTotpChallenge(setup.factorId, '654321', failVerifyAalMock.client),
    /niveau de sécurité requis \(aal2\)/i
  );
});

test('9. Protection StrictMode / useRef dans SuperAdminMfaPage.tsx et normalisation QR SVG', () => {
  const mfaPage = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/auth/SuperAdminMfaPage.tsx'),
    'utf8'
  );
  assert.match(mfaPage, /useRef/);
  assert.match(mfaPage, /inFlightSetupRef/);
  assert.match(mfaPage, /completedUserIdRef/);
  assert.match(mfaPage, /prepareSuperAdminTotpSetup/);

  const encoded = normalizeTotpQrCode(
    'data:image/svg+xml;utf-8,<svg><rect fill="#111"/></svg>'
  );
  assert.ok(encoded?.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.equal(encoded?.includes('#111'), false);
});
