import { createStore, useSelector, type StoreActionMap } from "@tanstack/react-store";
import { getLocale } from "@raceiq/client-platform/runtime";
export interface UiState {
  onboardingOpen: boolean;
  uiLocale: string;
}
interface UiActions extends StoreActionMap {
  openOnboarding: () => void;
  closeOnboarding: () => void;
  setUiLocale: (locale: string) => void;
}
const initialUiState: UiState = { onboardingOpen: false, uiLocale: getLocale() };
export const uiStore = createStore(initialUiState, (store): UiActions => ({
  openOnboarding: () => store.setState((state) => ({ ...state, onboardingOpen: true })),
  closeOnboarding: () => store.setState((state) => ({ ...state, onboardingOpen: false })),
  setUiLocale: (uiLocale) => store.setState((state) => ({ ...state, uiLocale })),
}));
export function useUiStore<T>(selector: (state: UiState) => T): T {
  return useSelector(uiStore, selector, { compare: Object.is });
}
