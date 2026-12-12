import { createContext, useContext } from 'react';

/**
 * Whether the enclosing top-level view (Dispatch or Fleet) is the one on screen. Both views
 * stay mounted so their state survives switching; hidden ones use this to pause work and to
 * restore scroll positions when they come back.
 */
export const ViewVisibilityContext = createContext(true);

export function useViewVisible(): boolean {
  return useContext(ViewVisibilityContext);
}
