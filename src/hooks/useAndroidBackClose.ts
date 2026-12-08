import { useEffect, useId, useRef } from 'react';

/**
 * Intercepte le bouton Retour physique / geste système Android (événement popstate)
 * pour fermer proprement un tiroir ou une feuille modale sans quitter la page courante.
 */
export function useAndroidBackClose(isOpen: boolean, onClose: () => void): void {
  const modalId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;

    let closedByPopState = false;
    const prevState =
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};

    // Ne pousse l'état sentinelle que s'il n'est pas déjà au sommet
    if (prevState.__comptoirModal !== modalId) {
      try {
        window.history.pushState(
          { ...prevState, __comptoirModal: modalId },
          ''
        );
      } catch {
        return;
      }
    }

    const handlePopState = () => {
      closedByPopState = true;
      onCloseRef.current();
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      if (!closedByPopState) {
        window.setTimeout(() => {
          const currentState =
            window.history.state && typeof window.history.state === 'object'
              ? (window.history.state as Record<string, unknown>)
              : null;
          if (currentState?.__comptoirModal === modalId) {
            window.history.back();
          }
        }, 0);
      }
    };
  }, [isOpen, modalId]);
}
