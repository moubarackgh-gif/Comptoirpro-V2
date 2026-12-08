import React, { useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { BedDouble } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { InputField } from '../../components/ui/InputField';
import {
  EmptyState,
  FeedbackBanner,
  LoadingState,
  SemanticStatusText,
} from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { useAndroidBackClose } from '../../hooks/useAndroidBackClose';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { hasPermission, isModuleEnabled } from '../../security/permissions';
import {
  checkInGuest,
  extendGuestStay,
  openCashRegister,
  recordStayPaymentAndOrCheckout,
  saveRoom,
} from '../../services/commercialStore';
import type { PaymentMethod, Room, RoomStatus, Stay } from '../../types/commercial';
import { BusinessModule, UserRole } from '../../types/domain';
import { formatDateFR, formatDateTimeFR, formatFCFA } from '../../utils/formatters';

type HebTab = 'rooms' | 'stays' | 'history';

const ROOM_STATUS_LABELS: Record<RoomStatus, string> = {
  libre: 'Libre',
  occupee: 'Occupée',
  a_nettoyer: 'À nettoyer',
  a_preparer: 'À préparer',
  indisponible: 'Indisponible',
};

export const HebergementModuleShell: React.FC = () => {
  const { organization, modules, profile, permissions } = useAuth();
  const { snapshot, loading, error, reload } = useWorkspace();
  const enabled = isModuleEnabled(organization, modules, BusinessModule.HEBERGEMENT);

  const [tab, setTab] = useState<HebTab>('rooms');
  const [roomNumber, setRoomNumber] = useState('');
  const [roomCategory, setRoomCategory] = useState('Standard');
  const [roomRate, setRoomRate] = useState('15000');

  // Formulaire arrivée client
  const [checkInRoomTarget, setCheckInRoomTarget] = useState<Room | null>(null);
  const [guestName, setGuestName] = useState('');
  const [guestBirthDate, setGuestBirthDate] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [guestIdInfo, setGuestIdInfo] = useState('');
  const [nightsCount, setNightsCount] = useState('1');
  const [advanceFcfa, setAdvanceFcfa] = useState('0');
  const [advanceMethod, setAdvanceMethod] = useState<PaymentMethod>('especes');
  const [observations, setObservations] = useState('');

  // Règlement / Départ
  const [stayActionTarget, setStayActionTarget] = useState<{
    stay: Stay;
    mode: 'payment' | 'checkout' | 'extend';
  } | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('especes');
  const [creditCustomerId, setCreditCustomerId] = useState('');
  const [nextRoomStatus, setNextRoomStatus] = useState<RoomStatus>('a_nettoyer');
  const [extraNights, setExtraNights] = useState('1');

  const [openingFloat, setOpeningFloat] = useState('20000');
  const [busy, setBusy] = useState(false);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionOk, setActionOk] = useState<string | null>(null);

  useAndroidBackClose(Boolean(checkInRoomTarget), () => {
    if (!busy) setCheckInRoomTarget(null);
  });
  useAndroidBackClose(Boolean(stayActionTarget), () => {
    if (!busy) setStayActionTarget(null);
  });

  const canManageRooms = profile?.role === UserRole.PATRON || profile?.role === UserRole.RESPONSABLE;
  const canOpenCash = hasPermission(profile, permissions, 'cash.open_close');

  const openHebReg = useMemo(
    () =>
      (snapshot?.cashRegisters ?? []).find(
        (r) => r.module === BusinessModule.HEBERGEMENT && r.status === 'open'
      ),
    [snapshot?.cashRegisters]
  );

  const activeStays = useMemo(
    () => (snapshot?.stays ?? []).filter((s) => s.status === 'active'),
    [snapshot?.stays]
  );
  const pastStays = useMemo(
    () => (snapshot?.stays ?? []).filter((s) => s.status !== 'active'),
    [snapshot?.stays]
  );

  const handleSaveRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !roomNumber.trim()) return;
    setBusy(true);
    setActionErr(null);
    try {
      await saveRoom(organization.id, {
        room_number: roomNumber,
        category: roomCategory,
        nightly_rate_fcfa: Number(roomRate) || 0,
      });
      setRoomNumber('');
      setActionOk('Chambre enregistrée.');
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Erreur chambre.');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeRoomState = async (room: Room, status: RoomStatus) => {
    if (!organization?.id) return;
    setBusy(true);
    setActionErr(null);
    try {
      await saveRoom(organization.id, {
        id: room.id,
        room_number: room.room_number,
        category: room.category,
        nightly_rate_fcfa: room.nightly_rate_fcfa,
        status,
      });
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Modification impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !checkInRoomTarget) return;
    setBusy(true);
    setActionErr(null);
    setActionOk(null);
    try {
      const nights = Math.max(1, Number(nightsCount) || 1);
      const expectedOut = new Date(Date.now() + nights * 24 * 60 * 60 * 1000).toISOString();
      await checkInGuest(organization.id, profile.id, {
        roomId: checkInRoomTarget.id,
        guestFullName: guestName,
        guestBirthDate: guestBirthDate || undefined,
        guestPhone,
        guestIdInfo,
        expectedCheckOutAt: expectedOut,
        nightlyRateFcfa: checkInRoomTarget.nightly_rate_fcfa,
        nightsCount: nights,
        advanceFcfa: Number(advanceFcfa) || 0,
        paymentMethod: advanceMethod,
        observations,
      });
      setActionOk(`Client ${guestName} installé en chambre ${checkInRoomTarget.room_number}.`);
      setCheckInRoomTarget(null);
      setGuestName('');
      setGuestPhone('');
      setGuestIdInfo('');
      setAdvanceFcfa('0');
      setObservations('');
      setTab('stays');
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Enregistrement impossible.');
    } finally {
      setBusy(false);
    }
  };

  const handleStayAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !profile?.id || !stayActionTarget) return;
    setBusy(true);
    setActionErr(null);
    try {
      const { stay, mode } = stayActionTarget;
      if (mode === 'extend') {
        const nights = Math.max(1, Number(extraNights) || 1);
        const newOut = new Date(
          new Date(stay.expected_check_out_at).getTime() + nights * 24 * 60 * 60 * 1000
        ).toISOString();
        await extendGuestStay(organization.id, stay.id, nights, newOut);
        setActionOk(`Séjour prolongé de ${nights} nuit(s).`);
      } else {
        await recordStayPaymentAndOrCheckout(organization.id, profile.id, {
          stayId: stay.id,
          paymentAmountFcfa: Number(paymentAmount) || 0,
          paymentMethod,
          creditCustomerId: paymentMethod === 'ardoise' ? creditCustomerId : null,
          checkout: mode === 'checkout',
          nextRoomStatus,
        });
        setActionOk(
          mode === 'checkout'
            ? `Départ validé pour ${stay.guest_full_name}.`
            : `Règlement enregistré pour ${stay.guest_full_name}.`
        );
      }
      setStayActionTarget(null);
      await reload();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Opération impossible.');
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return <Navigate to="/app" replace />;
  }

  return (
    <AppShellLayout pageTitle="Hébergement">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-slate-200/70 p-1 gap-1 overflow-x-auto">
            {(
              [
                { id: 'rooms', label: 'Chambres' },
                { id: 'stays', label: `Séjours actifs (${activeStays.length})` },
                { id: 'history', label: 'Historique départs' },
              ] as Array<{ id: HebTab; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={[
                  'px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                  tab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
                ].join(' ')}
              >
                {t.label}
              </button>
            ))}
          </div>

          <SemanticStatusText
            tone={openHebReg ? 'success' : 'warning'}
            label={openHebReg ? 'Caisse Hébergement ouverte' : 'Caisse Hébergement fermée'}
          />
        </div>

        {(error || actionErr) && (
          <FeedbackBanner tone="error" title="Information" message={(actionErr ?? error)!} />
        )}
        {actionOk && <FeedbackBanner tone="success" title="Validé" message={actionOk} />}

        {!openHebReg && canOpenCash && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-sm font-medium text-amber-950">
              Ouvrez la caisse Hébergement pour enregistrer avances et règlements nuitées.
            </p>
            <div className="flex gap-2">
              <input
                type="number"
                value={openingFloat}
                onChange={(e) => setOpeningFloat(e.target.value)}
                className="w-36 min-h-[44px] rounded-xl border border-amber-300 bg-white px-3 font-mono text-base"
              />
              <Button
                onClick={() =>
                  organization?.id &&
                  profile?.id &&
                  void openCashRegister(
                    organization.id,
                    profile.id,
                    BusinessModule.HEBERGEMENT,
                    Number(openingFloat) || 0
                  ).then(() => reload(true))
                }
                loading={busy}
              >
                Ouvrir caisse
              </Button>
            </div>
          </div>
        )}

        {loading ? (
          <LoadingState label="Chargement des chambres..." />
        ) : tab === 'rooms' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {canManageRooms && (
              <form
                onSubmit={(e) => void handleSaveRoom(e)}
                className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <h2 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
                  <BedDouble className="w-4 h-4 text-teal-700" aria-hidden="true" />
                  <span>Ajouter une chambre</span>
                </h2>
                <InputField
                  label="Numéro ou nom"
                  placeholder="Ex. 101, Suite A"
                  value={roomNumber}
                  onChange={(e) => setRoomNumber(e.target.value)}
                  required
                />
                <InputField
                  label="Catégorie"
                  placeholder="Standard, Ventilée, Climatisée, Suite"
                  value={roomCategory}
                  onChange={(e) => setRoomCategory(e.target.value)}
                  required
                />
                <InputField
                  label="Tarif nuitée (FCFA)"
                  type="number"
                  min={0}
                  value={roomRate}
                  onChange={(e) => setRoomRate(e.target.value)}
                  required
                />
                <Button type="submit" fullWidth loading={busy}>
                  Créer la chambre
                </Button>
              </form>
            )}

            <div className="lg:col-span-8 space-y-3">
              {(snapshot?.rooms ?? []).length === 0 ? (
                <EmptyState
                  title="Aucune chambre configurée"
                  description="Ajoutez vos chambres avec leur catégorie et tarif en FCFA pour démarrer les arrivées."
                />
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(snapshot?.rooms ?? []).map((room) => (
                    <div
                      key={room.id}
                      className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between">
                        <div>
                          <h3 className="font-display text-base font-bold text-slate-900">
                            Chambre {room.room_number}
                          </h3>
                          <p className="text-xs text-slate-500">
                            {room.category} ·{' '}
                            <span className="font-mono tabular-nums">
                              {formatFCFA(room.nightly_rate_fcfa)}/nuit
                            </span>
                          </p>
                        </div>
                        <SemanticStatusText
                          tone={
                            room.status === 'libre'
                              ? 'success'
                              : room.status === 'occupee'
                                ? 'danger'
                                : 'warning'
                          }
                          label={ROOM_STATUS_LABELS[room.status]}
                        />
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {room.status === 'libre' && (
                          <Button
                            fullWidth
                            onClick={() => setCheckInRoomTarget(room)}
                            className="min-h-[42px] text-xs"
                          >
                            Enregistrer une arrivée
                          </Button>
                        )}
                        {room.status !== 'occupee' && room.status !== 'libre' && (
                          <Button
                            variant="secondary"
                            fullWidth
                            onClick={() => void handleChangeRoomState(room, 'libre')}
                            className="min-h-[42px] text-xs"
                          >
                            Marquer Libre
                          </Button>
                        )}
                        {room.status === 'libre' && (
                          <Button
                            variant="ghost"
                            onClick={() => void handleChangeRoomState(room, 'indisponible')}
                            className="min-h-[38px] text-xs"
                          >
                            Maintenance
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : tab === 'stays' ? (
          activeStays.length === 0 ? (
            <EmptyState
              title="Aucun séjour en cours"
              description="Sélectionnez une chambre Libre pour enregistrer l’arrivée d’un client."
              actionLabel="Voir les chambres"
              onAction={() => setTab('rooms')}
            />
          ) : (
            <div className="space-y-4">
              {activeStays.map((stay) => {
                const remaining = stay.total_amount_fcfa - stay.amount_paid_fcfa;
                return (
                  <div
                    key={stay.id}
                    className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="font-display text-base font-bold text-slate-900">
                          {stay.guest_full_name} · Chambre {stay.room_number ?? stay.room_id}
                        </h3>
                        <p className="text-xs text-slate-500">
                          {stay.guest_phone} · Arrivée {formatDateTimeFR(stay.check_in_at)} · Départ prévu{' '}
                          {formatDateFR(stay.expected_check_out_at)} ({stay.nights_count} nuit{stay.nights_count > 1 ? 's' : ''})
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <p className="text-sm font-bold text-slate-900">
                          Total : {formatFCFA(stay.total_amount_fcfa)}
                        </p>
                        <p className="text-xs text-slate-600">
                          Payé : {formatFCFA(stay.amount_paid_fcfa)} · Solde :{' '}
                          <strong className={remaining > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                            {formatFCFA(remaining)}
                          </strong>
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                      {remaining > 0 && (
                        <Button
                          variant="secondary"
                          onClick={() => {
                            setPaymentAmount(String(remaining));
                            setStayActionTarget({ stay, mode: 'payment' });
                          }}
                          className="min-h-[40px] text-xs"
                        >
                          Encaisser un règlement
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        onClick={() => setStayActionTarget({ stay, mode: 'extend' })}
                        className="min-h-[40px] text-xs"
                      >
                        Prolonger séjour
                      </Button>
                      <Button
                        onClick={() => {
                          setPaymentAmount(String(remaining));
                          setStayActionTarget({ stay, mode: 'checkout' });
                        }}
                        className="min-h-[40px] text-xs"
                      >
                        Enregistrer le départ
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : pastStays.length === 0 ? (
          <EmptyState
            title="Aucun départ enregistré"
            description="L’historique des séjours clôturés et leurs règlements apparaîtront ici."
          />
        ) : (
          <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
            {pastStays.map((stay) => (
              <div
                key={stay.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
              >
                <div>
                  <p className="font-semibold text-slate-900">
                    {stay.guest_full_name} · Chambre {stay.room_number}
                  </p>
                  <p className="text-xs text-slate-500">
                    {formatDateFR(stay.check_in_at)} → {formatDateFR(stay.actual_check_out_at)}
                  </p>
                </div>
                <span className="font-mono text-sm font-bold tabular-nums">
                  {formatFCFA(stay.amount_paid_fcfa)} / {formatFCFA(stay.total_amount_fcfa)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Modale Check-in */}
      {checkInRoomTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setCheckInRoomTarget(null);
          }}
        >
          <form
            onSubmit={(e) => void handleCheckIn(e)}
            className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl bg-white p-6 mobile-sheet-safe space-y-3.5 max-h-[90dvh] overflow-y-auto"
          >
            <h3 className="font-display text-lg font-bold text-slate-900">
              Arrivée · Chambre {checkInRoomTarget.room_number} (
              {formatFCFA(checkInRoomTarget.nightly_rate_fcfa)}/nuit)
            </h3>
            <InputField
              label="Nom et prénom du client"
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              required
            />
            <div className="grid grid-cols-2 gap-3">
              <InputField
                label="Date de naissance"
                type="date"
                value={guestBirthDate}
                onChange={(e) => setGuestBirthDate(e.target.value)}
              />
              <InputField
                label="Téléphone"
                type="tel"
                value={guestPhone}
                onChange={(e) => setGuestPhone(e.target.value)}
                required
              />
            </div>
            <InputField
              label="Pièce d’identité / informations essentielles"
              placeholder="Ex. CIP / Passeport N°..."
              value={guestIdInfo}
              onChange={(e) => setGuestIdInfo(e.target.value)}
            />
            <div className="grid grid-cols-2 gap-3">
              <InputField
                label="Nombre de nuits"
                type="number"
                min={1}
                value={nightsCount}
                onChange={(e) => setNightsCount(e.target.value)}
                required
              />
              <InputField
                label="Avance encaissée (FCFA)"
                type="number"
                min={0}
                value={advanceFcfa}
                onChange={(e) => setAdvanceFcfa(e.target.value)}
              />
            </div>
            {Number(advanceFcfa) > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {(['especes', 'mobile_money', 'carte'] as PaymentMethod[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setAdvanceMethod(m)}
                    className={`min-h-[40px] rounded-xl border text-xs font-semibold ${
                      advanceMethod === m
                        ? 'border-teal-700 bg-teal-50 text-teal-900'
                        : 'border-slate-200'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
            <InputField
              label="Observations"
              value={observations}
              onChange={(e) => setObservations(e.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setCheckInRoomTarget(null)}>
                Annuler
              </Button>
              <Button type="submit" loading={busy}>
                Valider l’arrivée
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Modale Règlement / Prolongation / Départ */}
      {stayActionTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setStayActionTarget(null);
          }}
        >
          <form
            onSubmit={(e) => void handleStayAction(e)}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white p-6 mobile-sheet-safe space-y-4 max-h-[90dvh] overflow-y-auto"
          >
            <h3 className="font-display text-lg font-bold text-slate-900">
              {stayActionTarget.mode === 'extend'
                ? 'Prolonger le séjour'
                : stayActionTarget.mode === 'checkout'
                  ? 'Validation du départ'
                  : 'Enregistrer un règlement'}
            </h3>

            {stayActionTarget.mode === 'extend' ? (
              <InputField
                label="Nuits supplémentaires"
                type="number"
                min={1}
                value={extraNights}
                onChange={(e) => setExtraNights(e.target.value)}
                required
              />
            ) : (
              <>
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1 font-mono tabular-nums">
                  <p>Total séjour : {formatFCFA(stayActionTarget.stay.total_amount_fcfa)}</p>
                  <p>Déjà payé : {formatFCFA(stayActionTarget.stay.amount_paid_fcfa)}</p>
                  <p className="font-bold">
                    Solde restant :{' '}
                    {formatFCFA(
                      stayActionTarget.stay.total_amount_fcfa -
                        stayActionTarget.stay.amount_paid_fcfa
                    )}
                  </p>
                </div>

                <InputField
                  label="Montant réglé maintenant (FCFA)"
                  type="number"
                  min={0}
                  max={
                    stayActionTarget.stay.total_amount_fcfa -
                    stayActionTarget.stay.amount_paid_fcfa
                  }
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value)}
                />

                {Number(paymentAmount) > 0 && (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      {(['especes', 'mobile_money', 'carte', 'ardoise'] as PaymentMethod[]).map(
                        (m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setPaymentMethod(m)}
                            className={`min-h-[40px] rounded-xl border text-xs font-semibold ${
                              paymentMethod === m
                                ? 'border-teal-700 bg-teal-50 text-teal-900'
                                : 'border-slate-200'
                            }`}
                          >
                            {m}
                          </button>
                        )
                      )}
                    </div>
                    {paymentMethod === 'ardoise' && (
                      <select
                        value={creditCustomerId}
                        onChange={(e) => setCreditCustomerId(e.target.value)}
                        className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-base"
                        required
                      >
                        <option value="">-- Client Ardoise --</option>
                        {(snapshot?.creditCustomers ?? []).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.full_name}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                )}

                {stayActionTarget.mode === 'checkout' && (
                  <div className="space-y-1.5">
                    <label className="block text-sm font-medium text-slate-800">
                      État de la chambre après départ
                    </label>
                    <select
                      value={nextRoomStatus}
                      onChange={(e) => setNextRoomStatus(e.target.value as RoomStatus)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-base"
                    >
                      <option value="a_nettoyer">À nettoyer</option>
                      <option value="a_preparer">À préparer</option>
                      <option value="libre">Libre immédiatement</option>
                    </select>
                  </div>
                )}
              </>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setStayActionTarget(null)}>
                Annuler
              </Button>
              <Button type="submit" loading={busy}>
                Confirmer
              </Button>
            </div>
          </form>
        </div>
      )}
    </AppShellLayout>
  );
};
