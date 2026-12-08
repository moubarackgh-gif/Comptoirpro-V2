import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createMemoryEncryptedPendingTotpVault,
  resetOfflineMemoryStoresForTests,
} from '../../offline/db.ts';
import {
  SUPER_ADMIN_TOTP_FRIENDLY_NAME,
  SUPER_ADMIN_TOTP_STORAGE_PREFIX,
  SUPER_ADMIN_TOTP_TTL_MS,
  cleanupUnverifiedSuperAdminTotpFactors,
  clearPendingTotpEnrollment,
  clearPendingTotpEnrollmentEverywhere,
  enrollSuperAdminTotp,
  normalizeTotpQrCode,
  prepareSuperAdminTotpSetup,
  readPendingTotpEnrollment,
  restartSuperAdminTotpEnrollment,
  verifyTotpChallenge,
  type MfaClientLike,
  type MfaFactorLike,
  type SessionStorageLike,
} from '../../services/authService.ts';

interface StoredFactor extends MfaFactorLike {
  userId: string;
  secret: string;
  validCode: string;
}

function createMockSessionStorage(): SessionStorageLike & {
  dump: () => Record<string, string>;
} {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
    removeItem(key: string) {
      map.delete(key);
    },
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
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
                qr_code:
                  'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"><path fill="#000"/></svg>',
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

test('1. Premier enrôlement TOTP : génère un seul facteur et stocke QR + clé 10 min dans sessionStorage', async () => {
  const mock = createMockSupabaseMfa();
  const storage = createMockSessionStorage();
  const t0 = 1_700_000_000_000;

  const setup = await prepareSuperAdminTotpSetup('super-admin-1', mock.client, storage, t0);

  assert.equal(setup.status, 'enrolled');
  assert.ok(mock.calls.listFactors >= 1);
  assert.deepEqual(mock.calls.unenroll, []);
  assert.deepEqual(mock.calls.enroll, [SUPER_ADMIN_TOTP_FRIENDLY_NAME]);
  assert.equal(setup.factorId, 'totp-new-1');
  assert.ok(setup.qrCode.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.equal(setup.qrCode.includes('#000'), false);
  assert.equal(setup.secret, 'JBSWY3DPEHPK3PXP1');
  assert.equal(setup.expiresAt, t0 + SUPER_ADMIN_TOTP_TTL_MS);

  const pending = readPendingTotpEnrollment('super-admin-1', storage, t0 + 5_000);
  assert.equal(pending.state, 'valid');
  if (pending.state === 'valid') {
    assert.equal(pending.entry.factorId, setup.factorId);
    assert.equal(pending.entry.qrCode, setup.qrCode);
    assert.equal(pending.entry.secret, setup.secret);
    assert.equal(pending.entry.userId, 'super-admin-1');
  }
});

test('2. Retour depuis Google Authenticator / Aegis après 30s, 2 min et actualisation : même QR et même clé sans nouvel enrôlement', async () => {
  const mock = createMockSupabaseMfa();
  const storage = createMockSessionStorage();
  const t0 = 1_700_000_000_000;

  const first = await prepareSuperAdminTotpSetup('super-admin-1', mock.client, storage, t0);
  assert.equal(first.status, 'enrolled');

  // Retour après 30 secondes
  const after30s = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    mock.client,
    storage,
    t0 + 30_000
  );
  assert.equal(after30s.status, 'restored');
  assert.equal(after30s.factorId, first.factorId);
  assert.equal(after30s.qrCode, first.qrCode);
  assert.equal(after30s.secret, first.secret);
  assert.equal(after30s.expiresAt, first.expiresAt);

  // Retour après 2 minutes + actualisation de la page
  const after2Min = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    mock.client,
    storage,
    t0 + 120_000
  );
  assert.equal(after2Min.status, 'restored');
  assert.equal(after2Min.factorId, first.factorId);
  assert.equal(after2Min.qrCode, first.qrCode);
  assert.equal(after2Min.secret, first.secret);

  // Aucun unenroll ni deuxième enroll ne doit avoir été exécuté
  assert.deepEqual(mock.calls.unenroll, []);
  assert.deepEqual(mock.calls.enroll, [SUPER_ADMIN_TOTP_FRIENDLY_NAME]);
  assert.equal(mock.factors.length, 1);
});

test('3. Expiration après 10 minutes : ne renouvelle jamais automatiquement et supprime sessionStorage', async () => {
  const mock = createMockSupabaseMfa();
  const storage = createMockSessionStorage();
  const t0 = 1_700_000_000_000;

  const first = await prepareSuperAdminTotpSetup('super-admin-1', mock.client, storage, t0);
  assert.equal(first.status, 'enrolled');

  // Juste avant expiration (9m59s) : toujours valide
  const justBefore = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    mock.client,
    storage,
    t0 + SUPER_ADMIN_TOTP_TTL_MS - 1_000
  );
  assert.equal(justBefore.status, 'restored');

  // À 10m00s+1 : expiré, aucune régénération silencieuse
  const expired = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    mock.client,
    storage,
    t0 + SUPER_ADMIN_TOTP_TTL_MS + 1
  );
  assert.equal(expired.status, 'expired');
  assert.equal(expired.qrCode, null);
  assert.equal(expired.secret, null);
  assert.equal(expired.expiresAt, null);
  assert.deepEqual(mock.calls.unenroll, []);
  assert.deepEqual(mock.calls.enroll, [SUPER_ADMIN_TOTP_FRIENDLY_NAME]);
  assert.deepEqual(storage.dump(), {});
});

test('4. Fermeture complète et réouverture de l’APK : restaure via coffre chiffré AES-GCM ou demande reprise explicite si coffre vidé', async () => {
  resetOfflineMemoryStoresForTests();
  const mock = createMockSupabaseMfa();
  const storage = createMockSessionStorage();
  const vault = createMemoryEncryptedPendingTotpVault();
  const t0 = 1_700_000_000_000;

  const first = await prepareSuperAdminTotpSetup('super-admin-1', mock.client, storage, t0, vault);
  assert.equal(first.status, 'enrolled');

  // Vérifie que le coffre chiffré stocke un ciphertext opaque sans secret en clair
  const records = vault.dumpCiphertextRecords();
  assert.equal(records.length, 1);
  assert.equal(records[0]?.ciphertextHex.includes(first.secret), false);

  // Simulation d'une fermeture complète de l'APK/TWA : sessionStorage est intégralement vidé
  const freshStorageAfterApkKill = createMockSessionStorage();
  const restoredFromVault = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    mock.client,
    freshStorageAfterApkKill,
    t0 + 4 * 60_000,
    vault
  );
  assert.equal(restoredFromVault.status, 'restored');
  assert.equal(restoredFromVault.factorId, first.factorId);
  assert.equal(restoredFromVault.qrCode, first.qrCode);
  assert.equal(restoredFromVault.secret, first.secret);
  assert.equal(restoredFromVault.expiresAt, first.expiresAt);
  // sessionStorage doit également être réhydraté pour les lectures synchrones suivantes
  assert.equal(
    readPendingTotpEnrollment('super-admin-1', freshStorageAfterApkKill, t0 + 4 * 60_000 + 1000).state,
    'valid'
  );

  // Cas où toutes les données locales ont été purgées (ex: nouvel appareil ou cache effacé) :
  // NE JAMAIS supprimer automatiquement au montage
  const freshStorageNoVault = createMockSessionStorage();
  const missingLocal = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    mock.client,
    freshStorageNoVault,
    t0 + 5 * 60_000,
    null
  );
  assert.equal(missingLocal.status, 'missing_local_secret');
  assert.equal(missingLocal.factorId, first.factorId);
  assert.equal(missingLocal.qrCode, null);
  assert.equal(missingLocal.secret, null);
  assert.deepEqual(mock.calls.unenroll, []);
  assert.deepEqual(mock.calls.enroll, [SUPER_ADMIN_TOTP_FRIENDLY_NAME]);
});

test('5. Reprise explicite : seule action qui supprime le facteur unverified et génère une nouvelle clé', async () => {
  const mock = createMockSupabaseMfa({
    currentUserId: 'super-admin-1',
    initialFactors: [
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
  const storage = createMockSessionStorage();
  const t0 = 1_700_000_000_000;

  const first = await prepareSuperAdminTotpSetup('super-admin-1', mock.client, storage, t0);
  assert.equal(first.status, 'enrolled');
  assert.equal(first.secret, 'JBSWY3DPEHPK3PXP1');

  // Action explicite sur le bouton "Recommencer la configuration TOTP"
  const restarted = await restartSuperAdminTotpEnrollment(
    'super-admin-1',
    mock.client,
    storage,
    t0 + 601_000
  );
  assert.equal(restarted.status, 'enrolled');
  assert.deepEqual(restarted.removedFactorIds, ['totp-new-1']);
  assert.equal(restarted.factorId, 'totp-new-2');
  assert.equal(restarted.secret, 'JBSWY3DPEHPK3PXP2');
  assert.notEqual(restarted.secret, first.secret);
  assert.deepEqual(mock.calls.unenroll, ['totp-new-1']);

  // Les facteurs d'autres libellés et d'autres utilisateurs sont intacts
  assert.ok(mock.factors.some((f) => f.id === 'other-label-unverified'));
  assert.ok(mock.factors.some((f) => f.id === 'other-user-factor'));
});

test('6. Isolation par utilisateur dans sessionStorage et protection des facteurs déjà vérifiés', async () => {
  const storage = createMockSessionStorage();
  const t0 = 1_700_000_000_000;

  const mockAdmin1 = createMockSupabaseMfa({ currentUserId: 'super-admin-1' });
  const setup1 = await prepareSuperAdminTotpSetup('super-admin-1', mockAdmin1.client, storage, t0);
  assert.equal(setup1.status, 'enrolled');

  // Un autre utilisateur ne peut pas lire ni restaurer la clé temporaire de super-admin-1
  const readByOther = readPendingTotpEnrollment('super-admin-2', storage, t0 + 1_000);
  assert.equal(readByOther.state, 'missing');
  assert.ok(storage.getItem(`${SUPER_ADMIN_TOTP_STORAGE_PREFIX}super-admin-1`));

  await assert.rejects(
    () => prepareSuperAdminTotpSetup('super-admin-2', mockAdmin1.client, storage, t0 + 1_000),
    /Incohérence de session détectée/i
  );

  // Facteur déjà vérifié : jamais supprimé, même lors d'un restart ou cleanup
  const verifiedMock = createMockSupabaseMfa({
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

  const challengeOnly = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    verifiedMock.client,
    storage,
    t0
  );
  assert.equal(challengeOnly.status, 'challenge_required');
  assert.equal(challengeOnly.factorId, 'verified-1');
  assert.equal(challengeOnly.qrCode, null);
  assert.deepEqual(verifiedMock.calls.unenroll, []);
  assert.deepEqual(verifiedMock.calls.enroll, []);

  const cleanup = await cleanupUnverifiedSuperAdminTotpFactors('super-admin-1', verifiedMock.client);
  assert.equal(cleanup.verifiedFactor?.id, 'verified-1');
  assert.deepEqual(cleanup.removedFactorIds, ['stale-2']);
  assert.ok(verifiedMock.factors.some((f) => f.id === 'verified-1' && f.status === 'verified'));

  await assert.rejects(
    () =>
      enrollSuperAdminTotp(
        SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        verifiedMock.client,
        'super-admin-1',
        storage,
        t0
      ),
    /facteur TOTP vérifié est déjà actif/i
  );
});

test('7. Code incorrect conserve la clé temporaire, code correct élève en aal2 et purge immédiatement sessionStorage', async () => {
  const mock = createMockSupabaseMfa();
  const storage = createMockSessionStorage();
  const t0 = 1_700_000_000_000;

  const setup = await prepareSuperAdminTotpSetup('super-admin-1', mock.client, storage, t0);
  assert.equal(setup.status, 'enrolled');
  assert.equal(
    readPendingTotpEnrollment('super-admin-1', storage, t0 + 1_000).state,
    'valid'
  );

  // Code incorrect : reste en aal1 et garde les données temporaires pour permettre une nouvelle saisie
  await assert.rejects(
    () => verifyTotpChallenge(setup.factorId, '000000', mock.client, storage, 'super-admin-1'),
    /incorrect ou expiré/i
  );
  assert.equal(mock.getLevel(), 'aal1');
  assert.equal(
    readPendingTotpEnrollment('super-admin-1', storage, t0 + 2_000).state,
    'valid'
  );

  // Code correct : élève en aal2 et supprime immédiatement les données temporaires de sessionStorage
  const verified = await verifyTotpChallenge(
    setup.factorId,
    '654321',
    mock.client,
    storage,
    'super-admin-1'
  );
  assert.equal(verified.currentLevel, 'aal2');
  assert.equal(mock.getLevel(), 'aal2');
  assert.deepEqual(storage.dump(), {});
  assert.equal(readPendingTotpEnrollment('super-admin-1', storage, t0 + 2_000).state, 'missing');
});

test('8. Erreur explicite sur reprise ou vérification sans conserver d’ancienne clé ni journaliser de secret', async () => {
  const storage = createMockSessionStorage();
  const t0 = 1_700_000_000_000;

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
    () =>
      restartSuperAdminTotpEnrollment(
        'super-admin-1',
        failUnenrollMock.client,
        storage,
        t0
      ),
    /Impossible de nettoyer l’ancienne configuration TOTP incomplète/i
  );
  assert.deepEqual(failUnenrollMock.calls.enroll, []);
  assert.deepEqual(storage.dump(), {});

  const failVerifyAalMock = createMockSupabaseMfa({ failAalElevationAfterVerify: true });
  const setup = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    failVerifyAalMock.client,
    storage,
    t0
  );
  assert.equal(setup.status, 'enrolled');
  await assert.rejects(
    () =>
      verifyTotpChallenge(
        setup.factorId,
        '654321',
        failVerifyAalMock.client,
        storage,
        'super-admin-1'
      ),
    /niveau de sécurité requis \(aal2\)/i
  );

  clearPendingTotpEnrollment(undefined, storage);
  assert.deepEqual(storage.dump(), {});
});

test('9. Garde-fous SuperAdminMfaPage.tsx : StrictMode useRef, restauration, expiration, reprise explicite et zéro log', () => {
  const mfaPage = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/auth/SuperAdminMfaPage.tsx'),
    'utf8'
  );
  assert.match(mfaPage, /useRef/);
  assert.match(mfaPage, /inFlightSetupRef/);
  assert.match(mfaPage, /completedUserIdRef/);
  assert.match(mfaPage, /prepareSuperAdminTotpSetup/);
  assert.match(mfaPage, /restartSuperAdminTotpEnrollment/);
  assert.match(mfaPage, /clearPendingTotpEnrollment/);
  assert.match(mfaPage, /readPendingTotpEnrollment/);
  assert.match(mfaPage, /visibilitychange/);
  assert.match(mfaPage, /Recommencer la configuration TOTP/);
  assert.equal(mfaPage.includes('console.log'), false);

  const authService = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/authService.ts'),
    'utf8'
  );
  assert.equal(authService.includes('console.log'), false);

  const encoded = normalizeTotpQrCode(
    'data:image/svg+xml;utf-8,<svg><rect fill="#111"/></svg>'
  );
  assert.ok(encoded?.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.equal(encoded?.includes('#111'), false);
});

test('10. Coffre chiffré AES-GCM : purge immédiate après validation aal2 et expiration 10 min après fermeture APK', async () => {
  resetOfflineMemoryStoresForTests();
  const mock = createMockSupabaseMfa();
  const storage = createMockSessionStorage();
  const vault = createMemoryEncryptedPendingTotpVault();
  const t0 = 1_700_000_000_000;

  const setup = await prepareSuperAdminTotpSetup('super-admin-1', mock.client, storage, t0, vault);
  assert.equal(setup.status, 'enrolled');
  assert.equal(vault.dumpCiphertextRecords().length, 1);

  // Fermeture complète APK + réouverture après 10 minutes : expiration stricte dans le coffre aussi
  const expiredAfterKill = await prepareSuperAdminTotpSetup(
    'super-admin-1',
    mock.client,
    createMockSessionStorage(),
    t0 + SUPER_ADMIN_TOTP_TTL_MS + 500,
    vault
  );
  assert.equal(expiredAfterKill.status, 'expired');
  assert.equal(vault.dumpCiphertextRecords().length, 0);

  // Reprise explicite -> nouvelle clé -> fermeture/réouverture -> validation aal2 -> purge totale immédiate
  const restarted = await restartSuperAdminTotpEnrollment(
    'super-admin-1',
    mock.client,
    storage,
    t0 + SUPER_ADMIN_TOTP_TTL_MS + 1_000,
    vault
  );
  assert.equal(restarted.status, 'enrolled');
  assert.equal(vault.dumpCiphertextRecords().length, 1);

  const verified = await verifyTotpChallenge(
    restarted.factorId,
    '654321',
    mock.client,
    storage,
    'super-admin-1',
    vault
  );
  assert.equal(verified.currentLevel, 'aal2');
  assert.deepEqual(storage.dump(), {});
  assert.equal(vault.dumpCiphertextRecords().length, 0);
});

test('11. Protection AES-GCM AAD : rejet de toute réutilisation inter-utilisateurs et purge déconnexion', async () => {
  resetOfflineMemoryStoresForTests();
  const mock1 = createMockSupabaseMfa({ currentUserId: 'super-admin-1' });
  const mock2 = createMockSupabaseMfa({
    currentUserId: 'super-admin-2',
    initialFactors: [
      {
        id: 'totp-new-1',
        userId: 'super-admin-2',
        factor_type: 'totp',
        status: 'unverified',
        friendly_name: SUPER_ADMIN_TOTP_FRIENDLY_NAME,
        secret: 'JBSWY3DPEHPK3PXP1',
        validCode: '654321',
      },
    ],
  });
  const storage = createMockSessionStorage();
  const vault = createMemoryEncryptedPendingTotpVault();
  const t0 = 1_700_000_000_000;

  const setup = await prepareSuperAdminTotpSetup('super-admin-1', mock1.client, storage, t0, vault);
  assert.equal(setup.status, 'enrolled');

  // Tentative de copie du record + clé vers un autre userId -> AAD AES-GCM différent -> rejet strict
  vault.rekeyRecordForTamperTest('super-admin-1', 'super-admin-2');
  const crossUser = await prepareSuperAdminTotpSetup(
    'super-admin-2',
    mock2.client,
    createMockSessionStorage(),
    t0 + 5_000,
    vault
  );
  assert.equal(crossUser.status, 'missing_local_secret');

  // Purge explicite complète (équivalent déconnexion)
  await clearPendingTotpEnrollmentEverywhere('super-admin-1', storage, vault);
  assert.deepEqual(storage.dump(), {});
  assert.equal(vault.dumpCiphertextRecords().length, 0);
});
