import React, { useCallback, useEffect, useState } from 'react';
import { Smartphone, UserPlus } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { InputField } from '../../components/ui/InputField';
import {
  EmptyState,
  FeedbackBanner,
  LoadingState,
  SemanticStatusText,
} from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { validateEmail, validatePasswordStrength } from '../../security/permissions';
import {
  createStaffMemberViaFunction,
  fetchOrganizationAuditLogs,
  fetchOrganizationDeviceSessions,
  fetchTeamMembers,
  revokeDeviceSessionRemote,
  setMemberPermission,
  type TeamMemberWithPermissions,
} from '../../services/organizationService';
import {
  UserRole,
  type AuditLogEntry,
  type DeviceSession,
  type PermissionKey,
} from '../../types/domain';
import { PERMISSION_LABELS, ROLE_LABELS, formatDateTimeFR } from '../../utils/formatters';

type TabKey = 'team' | 'devices' | 'audit';

const ALL_PERMISSIONS = Object.keys(PERMISSION_LABELS) as PermissionKey[];

export const TeamSecurityPage: React.FC = () => {
  const { organization, profile } = useAuth();
  const [activeTab, setActiveTab] = useState<TabKey>('team');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [members, setMembers] = useState<TeamMemberWithPermissions[]>([]);
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  // Formulaire ajout employé / responsable
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'responsable' | 'employe'>('employe');
  const [creating, setCreating] = useState(false);

  // Révocation appareil perdu
  const [revokeTarget, setRevokeTarget] = useState<DeviceSession | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadData = useCallback(async () => {
    if (!organization?.id) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [teamData, sessionData, logData] = await Promise.all([
        fetchTeamMembers(organization.id),
        fetchOrganizationDeviceSessions(organization.id),
        fetchOrganizationAuditLogs(organization.id, 40),
      ]);
      setMembers(teamData);
      setSessions(sessionData);
      setAuditLogs(logData);
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Impossible de charger les données de sécurité.';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [organization?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleTogglePermission = async (
    member: TeamMemberWithPermissions,
    perm: PermissionKey
  ) => {
    if (!organization?.id) return;
    const currentlyGranted = member.permissions.includes(perm);
    setErrorMsg(null);
    try {
      await setMemberPermission(organization.id, member.id, perm, !currentlyGranted);
      setMembers((prev) =>
        prev.map((m) => {
          if (m.id !== member.id) return m;
          return {
            ...m,
            permissions: currentlyGranted
              ? m.permissions.filter((p) => p !== perm)
              : [...m.permissions, perm],
          };
        })
      );
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Modification de permission refusée.';
      setErrorMsg(msg);
    }
  };

  const handleCreateMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (newName.trim().length < 2) {
      setErrorMsg('Le nom complet est requis.');
      return;
    }
    const emailErr = validateEmail(newEmail);
    if (emailErr) {
      setErrorMsg(emailErr);
      return;
    }
    const passErr = validatePasswordStrength(newPassword);
    if (passErr) {
      setErrorMsg(passErr);
      return;
    }

    setCreating(true);
    try {
      await createStaffMemberViaFunction({
        full_name: newName.trim(),
        email: newEmail.trim().toLowerCase(),
        phone: newPhone.trim(),
        password: newPassword,
        role: newRole,
        permissions: newRole === 'responsable' ? ['pos.sell', 'stock.view', 'cash.open_close'] : ['pos.sell'],
      });
      setSuccessMsg(`Compte ${ROLE_LABELS[newRole as UserRole]} créé pour ${newName}.`);
      setNewName('');
      setNewEmail('');
      setNewPhone('');
      setNewPassword('');
      setShowCreateForm(false);
      await loadData();
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Impossible de créer le collaborateur (vérifiez le déploiement de la fonction Edge create-staff-user).';
      setErrorMsg(msg);
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    setErrorMsg(null);
    try {
      await revokeDeviceSessionRemote(revokeTarget.id, revokeTarget.user_id);
      setSuccessMsg(`Appareil « ${revokeTarget.device_label} » révoqué avec succès.`);
      setRevokeTarget(null);
      await loadData();
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Échec de la révocation.';
      setErrorMsg(msg);
    } finally {
      setRevoking(false);
    }
  };

  return (
    <AppShellLayout pageTitle="Équipe & Sécurité">
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="inline-flex rounded-xl bg-slate-200/70 p-1 gap-1 overflow-x-auto">
            {(
              [
                { id: 'team', label: 'Équipe & Droits' },
                { id: 'devices', label: 'Appareils connectés' },
                { id: 'audit', label: 'Journal d’audit' },
              ] as Array<{ id: TabKey; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={[
                  'px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                  activeTab === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900',
                ].join(' ')}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'team' && (
            <Button onClick={() => setShowCreateForm((v) => !v)}>
              <UserPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{showCreateForm ? 'Fermer le formulaire' : 'Ajouter un membre'}</span>
            </Button>
          )}
        </div>

        {errorMsg && <FeedbackBanner tone="error" title="Alerte" message={errorMsg} />}
        {successMsg && <FeedbackBanner tone="success" title="Opération réussie" message={successMsg} />}

        {showCreateForm && activeTab === 'team' && (
          <form
            onSubmit={(e) => void handleCreateMember(e)}
            className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-4"
          >
            <h2 className="font-display text-base font-bold text-slate-900">
              Nouveau compte Responsable ou Employé
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="Nom complet"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
              />
              <InputField
                label="Adresse e-mail"
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                required
              />
              <InputField
                label="Téléphone"
                type="tel"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
              />
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-slate-800">Rôle</label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as 'responsable' | 'employe')}
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base"
                >
                  <option value="employe">Employé (caisse &amp; service)</option>
                  <option value="responsable">Responsable (supervision)</option>
                </select>
              </div>
            </div>
            <InputField
              label="Mot de passe initial"
              type="password"
              hint="10 caractères minimum avec majuscule, minuscule et chiffre."
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setShowCreateForm(false)}>
                Annuler
              </Button>
              <Button type="submit" loading={creating}>
                Créer le compte
              </Button>
            </div>
          </form>
        )}

        {loading ? (
          <LoadingState />
        ) : activeTab === 'team' ? (
          members.length === 0 ? (
            <EmptyState
              title="Aucun membre enregistré"
              description="Ajoutez vos responsables et employés pour leur attribuer des accès contrôlés côté serveur."
            />
          ) : (
            <div className="space-y-4">
              {members.map((member) => {
                const isSelfOrPatron =
                  member.id === profile?.id || member.role === UserRole.PATRON;
                return (
                  <div
                    key={member.id}
                    className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div>
                        <h3 className="font-display text-base font-bold text-slate-900">
                          {member.full_name}
                        </h3>
                        <p className="text-xs text-slate-500">
                          {ROLE_LABELS[member.role]}
                          <span aria-hidden="true"> · </span>
                          <span>{member.email}</span>
                        </p>
                      </div>
                      <SemanticStatusText
                        tone={member.is_active ? 'success' : 'danger'}
                        label={member.is_active ? 'Compte actif' : 'Désactivé'}
                      />
                    </div>

                    {!isSelfOrPatron && (
                      <div className="border-t border-slate-100 pt-4">
                        <p className="text-xs font-semibold text-slate-600 mb-2.5">
                          Permissions contrôlées par PostgreSQL
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {ALL_PERMISSIONS.map((perm) => {
                            const granted = member.permissions.includes(perm);
                            return (
                              <button
                                key={perm}
                                type="button"
                                onClick={() => void handleTogglePermission(member, perm)}
                                aria-pressed={granted}
                                className={[
                                  'text-left rounded-xl border px-3 py-2.5 min-h-[44px] text-xs font-medium transition-colors',
                                  granted
                                    ? 'border-teal-700 bg-teal-50 text-teal-950'
                                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50',
                                ].join(' ')}
                              >
                                {PERMISSION_LABELS[perm]}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : activeTab === 'devices' ? (
          sessions.length === 0 ? (
            <EmptyState
              title="Aucun appareil enregistré"
              description="Les téléphones Android et ordinateurs connectés à votre établissement apparaîtront ici."
            />
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
              {sessions.map((session) => {
                const owner = members.find((m) => m.id === session.user_id);
                return (
                  <div
                    key={session.id}
                    className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
                  >
                    <div className="flex items-start gap-3">
                      <div className="h-10 w-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                        <Smartphone className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          {session.device_label}
                        </p>
                        <p className="text-xs text-slate-500">
                          {owner?.full_name ?? 'Utilisateur'}
                          <span aria-hidden="true"> · </span>
                          <span className="font-mono tabular-nums">
                            Vu le {formatDateTimeFR(session.last_seen_at)}
                          </span>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <SemanticStatusText
                        tone={session.is_revoked ? 'danger' : 'success'}
                        label={session.is_revoked ? 'Révoqué' : 'Autorisé'}
                      />
                      {!session.is_revoked && (
                        <Button
                          variant="danger"
                          onClick={() => setRevokeTarget(session)}
                          className="min-h-[42px] py-2 px-3.5 text-xs"
                        >
                          Révoquer cet appareil
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : auditLogs.length === 0 ? (
          <EmptyState
            title="Aucune trace d’audit"
            description="Toutes les actions sensibles (validations, changements de permissions, révocations) seront consignées ici."
          />
        ) : (
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="divide-y divide-slate-100">
              {auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{log.action}</p>
                    <p className="text-xs text-slate-500">
                      {log.actor_role ? ROLE_LABELS[log.actor_role] : 'Système'}
                      <span aria-hidden="true"> · </span>
                      <span>{log.entity_type}</span>
                    </p>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {formatDateTimeFR(log.created_at)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Révoquer cet appareil perdu ?"
        description="L’appareil sélectionné sera immédiatement bloqué et déconnecté côté serveur. L’utilisateur devra se reconnecter depuis un appareil autorisé."
        confirmLabel="Révoquer immédiatement"
        destructive
        loading={revoking}
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => void handleConfirmRevoke()}
      />
    </AppShellLayout>
  );
};
