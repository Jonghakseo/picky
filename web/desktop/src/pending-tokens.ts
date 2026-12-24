/** Numbers Swift writes into code without a name, so no generated token carries them. Everything else is in `tokens.ts`. */
export const PENDING = {
  /** `PickyHUDDockExpansionState.update` in Picky/HUD/Dock/PickyHUDDockExpansion.swift. */
  expandDelayMs: 200,
  collapseDelayMs: 300,
  /** The screen height neither the rail nor the card may use: `computeAvailableDockRailLength` in PickyHUDOverlayManager.swift. */
  verticalReserve: 160,
} as const;
