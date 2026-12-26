import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** The fixed footer of the sign-in panel; null until it is mounted. */
export const AuthFooterSlot = createContext<HTMLElement | null>(null);

/**
 * The buttons of a sign-in step, shown in the panel's fixed footer so they stay in reach while the fields scroll.
 * They are outside the form in the page, so a submit button needs `form={id of the form}`.
 */
export function AuthActions({ children }: { children: ReactNode }) {
  const slot = useContext(AuthFooterSlot);
  return slot && createPortal(children, slot);
}
